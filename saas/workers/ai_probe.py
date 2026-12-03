"""Check whether a catalog model can produce a clip using a synthetic transcript."""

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
    try:
        if model not in ai.list_models():
            return {"candidate_error": "not_in_catalog"}
        clips, _, _ = ai.call(model, SAMPLE, SCHEMA, timeout=12)
    except ai.AIError as error:
        if str(error).startswith("HTTP 429 "):
            return {"candidate_error": "quota"}
        if str(error) == "The AI did not answer with JSON.":
            return {"candidate_error": "invalid_clip"}
        raise RuntimeError("The configured AI provider rejected the candidate test.") from None

    if not isinstance(clips, list) or len(clips) != 1:
        return {"candidate_error": "invalid_clip"}
    try:
        clip = CandidateClip.model_validate(clips[0])
    except ValidationError:
        return {"candidate_error": "invalid_clip"}
    if clip.end - clip.start < 15:
        return {"candidate_error": "invalid_clip"}
    return {"candidate_clip": clip.model_dump(include={"start", "end", "score"})}
