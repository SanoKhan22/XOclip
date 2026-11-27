"""Schedule video jobs and individual clip renders fairly across users, giving short tasks priority."""
import collections
import threading
import time

from . import config, load


class _FairQueue:
    """Round-robin queue by user so one user's batch never starves everyone else.

    Items queued with ``user=None`` go into the high-priority ``quick`` lane (single-clip remakes).
    """

    def __init__(self, max_running=None, stagger: float = 6.0, check_load: bool = True, count_quick: bool = False):
        self.cv = threading.Condition()
        self.quick = collections.deque()
        self.lines = {}                       # user -> their waiting items, oldest first
        self.turn = collections.deque()       # users with something waiting, in turn order
        self.epoch = 0                        # goes up whenever the line moves
        self._pos = (0.0, {})
        self.running = 0                      # items currently executing
        self.last_start = 0.0
        self.held = False                     # waiting only because the machine is near full
        self._max_running = max_running
        self._stagger = stagger
        self._check_load = check_load
        self._count_quick = count_quick

    def _cap(self) -> int:
        if callable(self._max_running):
            return max(1, int(self._max_running()))
        if self._max_running is not None:
            return max(1, int(self._max_running))
        return max(1, int(config.JOB_WORKERS))

    def _room(self) -> bool:
        """May one more item start?"""
        if self.running == 0:
            return True
        if self.running >= self._cap():
            return False
        if self._stagger > 0 and time.time() - self.last_start <= self._stagger:
            return False
        if self._check_load and load.busy():
            return False
        return True

    def done(self):
        with self.cv:
            self.running = max(0, self.running - 1)
            self.cv.notify_all()

    def put(self, item, user=None):
        with self.cv:
            if user is None:
                self.quick.append(item)
            else:
                if user not in self.lines:
                    self.lines[user] = collections.deque()
                    self.turn.append(user)
                self.lines[user].append(item)
            self.epoch += 1
            self.cv.notify()

    def get(self, quick_only=False):
        with self.cv:
            while True:
                if self.quick and (not self._check_load or quick_only or self.running < self._cap()):
                    self.epoch += 1
                    if self._count_quick:
                        self.running += 1
                    return self.quick.popleft()
                if not quick_only and self.turn:
                    if self._room():
                        break
                    if not self.held:
                        self.held = True
                        self.epoch += 1
                elif self.held:
                    self.held = False
                    self.epoch += 1
                self.cv.wait(1.0)
            self.epoch += 1
            self.held = False
            self.running += 1
            self.last_start = time.time()
            user = self.turn.popleft()
            item = self.lines[user].popleft()
            if self.lines[user]:
                self.turn.append(user)
            else:
                del self.lines[user]
            return item

    def depth(self) -> int:
        with self.cv:
            return len(self.quick) + sum(len(q) for q in self.lines.values())

    def ahead(self) -> dict:
        """job id -> how many items will start before it. Worked out at most once a second."""
        with self.cv:
            if time.time() - self._pos[0] < 1:
                return self._pos[1]
            out, lines, order, n = {}, {u: list(q) for u, q in self.lines.items()}, list(self.turn), 0
            depth = 0
            while order:
                nxt = []
                for u in order:
                    if depth < len(lines[u]):
                        item = lines[u][depth]
                        key = item[1] if isinstance(item, tuple) and len(item) > 1 else id(item)
                        out[key] = n
                        n += 1
                        if depth + 1 < len(lines[u]):
                            nxt.append(u)
                order, depth = nxt, depth + 1
            self._pos = (time.time(), out)
            return out
