"""Replay a pair of overlapping moments without calling a provider or rendering video."""
import json
import re
import tempfile
from unittest.mock import patch
from contextlib import ExitStack
from pathlib import Path
import sys

sys.path.insert(0, ".")
import httpx
import numpy as np
from studio import brain, creators, jobs
from studio.selection.inputs import save_inputs, replay_inputs
from studio.selection.recorded import select, select_for_job, shortlist


def run():
    # One timestamped line per second. The reply at 120 and the reveal at 145
    # share setup but end on different words.
    words = [dict(w=f"line{i}.", s=i, e=i + .2) for i in range(180)]
    levels = np.zeros(180)
    options = {"min_len": 15, "max_len": 60, "max_clips": 0}
    proposals = [dict(first=75, payoff=119, last=120), dict(first=100, payoff=144, last=145)]
    counts = []
    def answer(prompt, schema, purpose, **_k):
        counts.append(purpose)
        if purpose.endswith("finding moments"):
            rows = proposals
        elif purpose.endswith("ranking finalists"):
            rows = [{"candidate": 1}, {"candidate": 0}]
        else:
            rows = [dict(p, candidate=i, score=85-i, title=f"moment {i}", hook="Look again") for i, p in enumerate(proposals)]
        return rows, "fixture", 10

    def replay(folder):
        return select(words, levels, 0, 180, options, "Recorded stream", "", folder, lambda stage, fraction: None)

    with tempfile.TemporaryDirectory() as folder:
        with patch.object(brain, "ask_ai", side_effect=answer):
            result = replay(folder)
        assert [c["payoff_line"] for c in result["plan"]] == [119, 144]
        assert all(15 <= c["end"] - c["start"] <= 60 for c in result["plan"])
        with patch.object(brain, "ask_ai", side_effect=AssertionError("repeated AI call")):
            assert replay(folder) == result
    print("PASS distinct overlapping moments and a cross-window ending survive; saved plan replays")

    with tempfile.TemporaryDirectory() as folder:
        def same_payoff(prompt, schema, purpose, **_k):
            rows, model, tokens = answer(prompt, schema, purpose)
            if purpose.endswith("reviewing moments"):
                rows[1].update(first=100, payoff=119, last=120)
            return rows, model, tokens
        with patch.object(brain, "ask_ai", side_effect=same_payoff):
            assert len(replay(folder)["plan"]) == 1
    print("PASS alternate cuts of the same payoff yield one clip")

    with tempfile.TemporaryDirectory() as folder:
        def weak(prompt, schema, purpose, **_k):
            rows, model, tokens = answer(prompt, schema, purpose)
            if purpose.endswith("reviewing moments"):
                for row in rows:
                    row["score"] = 45
            return rows, model, tokens
        with patch.object(brain, "ask_ai", side_effect=weak):
            assert replay(folder)["plan"] == []
    print("PASS a low-scoring review cannot fill an empty slot")

    with tempfile.TemporaryDirectory() as folder, ExitStack() as mocks:
        mocks.enter_context(jobs.ctx.as_user("fixture"))
        def replace(obj, name, **kwargs):
            return mocks.enter_context(patch.object(obj, name, **kwargs))
        replace(jobs.config, "user_dir", return_value=Path(folder))
        replace(jobs.config, "ai_ready", return_value=True)
        replace(jobs.media, "probe", return_value={"duration": 180, "width": 640, "height": 360})
        replace(jobs.media, "save_thumb", return_value=False)
        replace(jobs.media, "extract_audio")
        replace(jobs.media, "load_audio", return_value=np.zeros(16000 * 180, dtype=np.float32))
        replace(jobs.quality, "static_ranges", return_value=[])
        replace(jobs.transcribe, "model_ready", return_value=True)
        replace(jobs.transcribe, "transcribe", return_value=words)
        replace(brain, "ask_ai", side_effect=answer)
        render = replace(jobs, "render_one", side_effect=lambda j, c, w: c.update(status="done"))
        job = jobs.create({"type": "file", "path": "fixture.mp4", "name": "Recorded stream"}, {}, enqueue=False)
        jobs._run_job(job)
        assert job["status"] == "done" and render.call_count == 2
        assert [c["payoff_line"] for c in job["clips"]] == [119, 144]
    print("PASS a new recording queues both approved clips through the video job")

    options["max_clips"] = 1
    with tempfile.TemporaryDirectory() as folder, patch.object(brain, "ask_ai", side_effect=answer):
        assert replay(folder)["plan"][0]["payoff_line"] == 144
    print("PASS a late candidate can win an explicit one-clip limit")

    long_words = [dict(w=f"line{i}.", s=i, e=i + .2) for i in range(2100)]
    long_proposals = [dict(first=355, payoff=382, last=383), dict(first=2040, payoff=2060, last=2065)]
    seen_sections = []
    def long_answer(prompt, schema, purpose, **_k):
        if purpose.endswith("finding moments"):
            low, high = map(int, re.search(r"starting on line IDs (\d+) through (\d+)", prompt).groups())
            seen_sections.append((low, high))
            rows = [p for p in long_proposals if low <= p["first"] <= high]
            for p in rows:
                assert f'{p["last"]} [' in prompt
        elif purpose.endswith("reviewing moments"):
            rows = [dict(p, candidate=i, score=85-i) for i, p in enumerate(long_proposals)]
        else:
            rows = [{"candidate": 1}, {"candidate": 0}]
        return rows, "fixture", 10
    with tempfile.TemporaryDirectory() as folder, patch.object(brain, "ask_ai", side_effect=long_answer):
        fractions = []
        result = select(long_words, [], 0, 2100, options, "", "", folder, lambda stage, fraction: fractions.append(fraction))
        assert fractions == sorted(fractions) and len(set(fractions)) >= 4
        assert len(seen_sections) > 1 and seen_sections[-1][1] == 2099
        assert all(a[1] + 1 == b[0] for a, b in zip(seen_sections, seen_sections[1:]))
        assert result["plan"][0]["payoff_line"] == 2060
    print("PASS a 35-minute recording covers every start and can pick its final minute")

    with tempfile.TemporaryDirectory() as folder:
        result = select([], [], 0, 180, options, "", "", folder, lambda stage, fraction: None)
        assert result["plan"] == []
    print("PASS silence needs no AI and produces no clips")

    with tempfile.TemporaryDirectory() as folder:
        def interrupted(prompt, schema, purpose, **_k):
            if purpose.endswith("reviewing moments"):
                raise RuntimeError("provider unavailable")
            return answer(prompt, schema, purpose)
        try:
            with patch.object(brain, "ask_ai", side_effect=interrupted):
                replay(folder)
        except RuntimeError:
            pass
        else:
            raise AssertionError("provider failure should be visible")
        counts.clear()
        with patch.object(brain, "ask_ai", side_effect=answer):
            replay(folder)
        assert all(not p.endswith("finding moments") for p in counts)
    print("PASS review resumes without repeating completed discovery")

    with tempfile.TemporaryDirectory() as folder:
        budgets = []
        calls = 0
        def cut_off_once(prompt, schema, purpose, **kwargs):
            nonlocal calls
            calls += 1
            budgets.append((purpose, kwargs.get("budget")))
            if calls == 1:
                raise brain.ProviderUnavailable("The AI answer was cut off") from brain.ai.AIError("cut off")
            return answer(prompt, schema, purpose)
        with patch.object(brain, "ask_ai", side_effect=cut_off_once):
            retry_result = replay(folder)
        assert retry_result["plan"] and any(
            retry_budget == base_budget * 2
            for purpose, retry_budget in budgets if retry_budget
            for base_budget in [2500 if purpose.endswith("finding moments") else 4000 if purpose.endswith("reviewing moments") else 1200]
        ), str(budgets)
    print("PASS an output-limited answer is retried once with twice the response budget")

    with tempfile.TemporaryDirectory() as folder:
        truncated_batches, two_candidate_failures = [], 0
        split_proposals = [dict(first=75, payoff=119, last=120), dict(first=100, payoff=144, last=145)]
        def split_after_cutoff(prompt, schema, purpose, **_kwargs):
            nonlocal two_candidate_failures
            if purpose.endswith("finding moments"):
                return split_proposals, "fixture", 10
            if purpose.endswith("reviewing moments"):
                ids = [int(x) for x in re.findall(r"Candidate (\d+):", prompt)]
                truncated_batches.append(ids)
                if len(ids) > 1 and two_candidate_failures < 2:
                    two_candidate_failures += 1
                    raise brain.ProviderUnavailable("The AI answer was cut off") from brain.ai.AIError("cut off")
                cid = ids[0]
                p = split_proposals[cid]
                return [dict(p, candidate=cid, hook_score=20, standalone_score=20, payoff_score=20,
                             energy_score=20, score=80, title="Moment", hook="THE CLUTCH PLAY",
                             description="A clutch play.", hashtags=["game"], highlight_words=["clutch"],
                             category="clutch")], "fixture", 10
            return [{"candidate": k} for k in range(2)], "fixture", 10
        prior_limit = options["max_clips"]
        options["max_clips"] = 0
        with patch.object(brain, "ask_ai", side_effect=split_after_cutoff):
            split_result = replay(folder)
        options["max_clips"] = prior_limit
        assert len(split_result["plan"]) == 2, str((split_result["plan"], truncated_batches))
        assert truncated_batches.count([0, 1]) == 2 and [0] in truncated_batches and [1] in truncated_batches, str(truncated_batches)
    print("PASS a still-truncated review batch is split and all candidates are reviewed")

    with tempfile.TemporaryDirectory() as folder:
        def production():
            return select_for_job(words, levels, 0, 180, options, "", "", folder, lambda *args: None, [])
        checkpoint = Path(folder) / "selection.json"
        with patch.object(jobs.config, "ai_ready", return_value=False), patch.object(brain, "ask_ai", side_effect=AssertionError):
            checkpoint.write_text(json.dumps({"windows": 1, "accepted": []}))
            assert "loudness-only" in production()["note"]
            checkpoint.write_text(json.dumps({"plan": [], "tokens": 15, "model": "saved"}))
            assert production()["model"] == "saved"
            clip = {"start": 0, "end": 20, "score": 90, "payoff_line": 2}
            checkpoint.write_text(json.dumps({"accepted": [clip], "model": "saved", "tokens": 10}))
            assert production()["plan"] == [clip]
        checkpoint.unlink()
        sizes = []
        def timeout(prompt, schema, purpose, **_k):
            sizes.append(len(prompt))
            raise brain.ProviderUnavailable("Provider timed out") from httpx.ReadTimeout("timed out")
        with patch.object(jobs.config, "ai_ready", return_value=True), patch.object(brain, "ask_ai", side_effect=timeout):
            recovered = production()
            # two questions may be in flight, so a timeout can cost both: what matters is that the run
            # comes back with smaller questions than the biggest one it tried, and still recovers the plan
            assert len(sizes) >= 2 and sizes[-1] < max(sizes), str(sizes)
            assert len(recovered["plan"]) == 1 and "loudness-only" in recovered["note"]
    print("PASS a timeout retries a smaller window and missing credentials recover complete or partial work")

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "words.json"
        path.write_text("[]")
        signal = np.array([-45, -60, -10, -55, -50], dtype=np.float32)
        save_inputs(folder, words, signal, [(5, 25)], 4, 184)
        saved_words, db, static, offset, end = replay_inputs(path, {}, 200)
        assert saved_words == words and np.array_equal(signal, db) and static == [[5, 25]]
        assert (offset, end) == (4, 184)
    print("PASS replay reads original selection words, loudness, static ranges and bounds")

    clips = [dict(payoff_line=i, score=score) for i, score in enumerate([72, 80, 84, 85, 90])]
    assert [c["score"] for c in shortlist(clips, {"max_clips": 0}, 300)] == [90, 85, 84]
    assert len(shortlist(clips, {"max_clips": 5}, 300)) == 5
    assert len(shortlist([dict(c, score=90) for c in clips], {"max_clips": 0}, 300)) == 5
    print("PASS Auto requires stronger extra picks while preserving high-scoring moments and explicit limits")

    # ---- the field contract: a sentence written as a hook is cut to a heading, and the punch words survive
    prompts, budgets = [], []
    def with_fields(prompt, schema, purpose, **_k):
        prompts.append((purpose, prompt))
        budgets.append((purpose, _k.get("budget")))
        rows, model, tokens = answer(prompt, schema, purpose)
        if purpose.endswith("reviewing moments"):
            for row in rows:
                row.update(hook="He tried it once and the whole lobby heard about it", title="t", description="d",
                           hashtags=["gaming", "clutch"], highlight_words=["lobby", "heard"], category="clutch")
        return rows, model, tokens
    with tempfile.TemporaryDirectory() as folder, patch.object(brain, "ask_ai", side_effect=with_fields):
        out = replay(folder)
    first = out["plan"][0]
    assert len(first["hook"].split()) <= 5, first["hook"]
    assert first["highlight_words"] == ["lobby", "heard"] and first["hashtags"][:2] == ["gaming", "clutch"], str(first)
    print("PASS a hook written as a sentence is cut to five words, and the punch words and tags survive")

    find = [p for purpose, p in prompts if purpose.endswith("finding moments")][0]
    review = [p for purpose, p in prompts if purpose.endswith("reviewing moments")][0]
    assert "at most 3 per section" in find
    assert "at most 5 words" in review and "highlight_words" in review and "THE 2-SECOND TEST" in review
    assert all(budget for _, budget in budgets), str(budgets)
    assert "Reviewed" in (out.get("note") or ""), str(out.get("note"))
    print("PASS discovery is bounded, the reviewer is given the hook and 2s rules, every call has a budget, the count is explained")

    assert jobs.DEFAULTS["max_clips"] == creators.DEFAULTS["max_clips"] == 0
    assert jobs.clean_options({"max_clips": 10}) == {"max_clips": 10}
    print("PASS new jobs default to Auto and explicit limits survive")

    # ---- subscores sum into score, soft tier & recovery lift yield on a 20-minute video, weak opener pulls back
    many_words = [dict(w=f"word{i}.", s=float(i), e=i + 0.2) for i in range(1200)]
    many_words[120]["w"] = "So"
    many_words[119] = {"w": "Wait.", "s": 119.0, "e": 119.2}
    snap_lines = [{"s": 119.0, "e": 119.2, "text": "Wait."}, {"s": 120.0, "e": 140.0, "text": "So anyway that happened."}]
    snapped_s, _ = brain._snap({"start": 120.0, "end": 140.0}, snap_lines, many_words[118:142], 15, 60, 1200)
    assert snapped_s < 120.0, f"expected weak opener pull-back, got {snapped_s}"

    def multi_answer(prompt, schema, purpose, **_k):
        if purpose.endswith("finding moments"):
            low, high = map(int, re.search(r"starting on line IDs (\d+) through (\d+)", prompt).groups())
            if low == 0:
                return [{"first": 20, "payoff": 45, "last": 46}, {"first": 60, "payoff": 85, "last": 86}], "fixture", 10
            return [], "fixture", 10
        if purpose.endswith("recovering moments"):
            low, high = map(int, re.search(r"lines (\d+) through (\d+)", prompt).groups())
            return [{"first": low + 5, "payoff": low + 28, "last": low + 29}], "fixture", 10
        if purpose.endswith("reviewing moments"):
            cids = [int(x) for x in re.findall(r"Candidate (\d+): (\{[^}]+\})", prompt)] if False else []
            out_rows = []
            for m in re.finditer(r"Candidate (\d+): \{'first': (\d+), 'payoff': (\d+), 'last': (\d+)\}", prompt):
                cid, f_i, p_i, l_i = map(int, m.groups())
                if cid == 1:
                    out_rows.append({"candidate": cid, "first": f_i, "payoff": p_i, "last": l_i,
                                     "hook_score": 16, "standalone_score": 16, "payoff_score": 16, "energy_score": 16,
                                     "score": 10, "hook": "GOOD BACKUP", "title": "t", "description": "d",
                                     "hashtags": ["tag"], "highlight_words": ["word"], "category": "story"})
                else:
                    out_rows.append({"candidate": cid, "first": f_i, "payoff": p_i, "last": l_i,
                                     "hook_score": 21, "standalone_score": 20, "payoff_score": 20, "energy_score": 19,
                                     "score": 50, "hook": "BIG MOMENT", "title": "t", "description": "d",
                                     "hashtags": ["tag"], "highlight_words": ["word"], "category": "clutch"})
            return out_rows, "fixture", 10
        cids = [int(x) for x in re.findall(r"^(\d+):", prompt, re.M)]
        return [{"candidate": k} for k in cids], "fixture", 10

    with (tempfile.TemporaryDirectory() as folder,
          patch.object(brain, "ask_ai", side_effect=multi_answer),
          patch("studio.selection.recorded.auto_floor", return_value=8)):
        res = select(many_words, np.zeros(1200), 0, 1200, {"min_len": 15, "max_len": 60, "max_clips": 0},
                     "Long test", "", folder, lambda *_: None)
    assert len(res["plan"]) >= 5, f"expected recovery + soft-tier yield >= 5, got {len(res['plan'])}"
    assert any(c["score"] == 80 for c in res["plan"]) and any(c["score"] == 64 for c in res["plan"])
    print("PASS subscore summation, weak-opener pullback, recovery pass, and soft-tier yield work together")


if __name__ == "__main__":
    run()
