"""Check whether a catalog model can produce a clip using a synthetic transcript."""

from time import perf_counter

import httpx
from pydantic import BaseModel, Field, ValidationError

from studio import ai
from studio.clip_schema import SCHEMA

SAMPLE = """Select exactly one standalone clip, 15 to 35 seconds long, from this timed transcript.
Use only these timestamps. Give it a 0–100 score, a hook, title, description, hashtags and a reason.
[0] I spent all morning building this cardboard bridge.
[6] It held two bricks yesterday, so today I brought a third.
[12] The moment I put it down, the bridge turned into a seesaw.
[19] The third brick slid off and landed right in my lunch bag.
[26] So the bridge failed, but at least my sandwich survived.
[33] Let's try a different design tomorrow.
"""


class CandidateClip(BaseModel):
    start: float = Field(ge=0, le=33, strict=True)
    end: float = Field(ge=0, le=33, strict=True)
    score: int = Field(ge=0, le=100, strict=True)
    hook: str = Field(min_length=1)
    title: str = Field(min_length=1)
    description: str
    hashtags: list[str]
    reason: str = Field(min_length=1)


def probe(model: str) -> dict:
    started = None
    try:
        if model not in ai.list_models():
            return {"candidate_error": "not_in_catalog"}
        started = perf_counter()
        clips, _, _ = ai.call(model, SAMPLE, SCHEMA, timeout=12)
        latency_ms = round((perf_counter() - started) * 1000)
    except ai.AIError as error:
        message = str(error)
        if message == "The AI did not answer with JSON.":
            return {"candidate_error": "invalid_clip"}
        code = message.split(" ", 2)[1] if message.startswith("HTTP ") else ""
        reason = {"401": "access", "403": "access", "404": "access",
                  "402": "payment", "429": "quota", "400": "unsupported",
                  "422": "unsupported", "408": "timeout", "504": "timeout"}.get(code, "unavailable")
        if reason == "timeout" and started is not None:
            return {"candidate_error": reason, "candidate_latency_ms": round((perf_counter() - started) * 1000)}
        return {"candidate_error": reason}
    except httpx.TimeoutException:
        if started is None:
            return {"candidate_error": "catalog_timeout"}
        return {"candidate_error": "timeout", "candidate_latency_ms": round((perf_counter() - started) * 1000)}
    except httpx.RequestError:
        return {"candidate_error": "unavailable"}
    except (ValueError, KeyError, IndexError, TypeError):
        return {"candidate_error": "invalid_clip"}

    if not isinstance(clips, list) or len(clips) != 1:
        return {"candidate_error": "invalid_clip"}
    try:
        clip = CandidateClip.model_validate(clips[0])
    except ValidationError:
        return {"candidate_error": "invalid_clip"}
    if clip.end - clip.start < 15:
        return {"candidate_error": "invalid_clip"}
    return {"candidate_clip": {**clip.model_dump(include={"start", "end", "score"}), "provider_latency_ms": latency_ms}}
