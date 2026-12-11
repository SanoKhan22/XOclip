"""Structured response requested from the clip selection model."""

from .rubric import RUBRIC

# The current rubric's criteria. Read from `studio/rubric.py` so the schema and the rubric cannot disagree
# about what is being scored (G4.2).
RECORDED_DIMENSIONS = RUBRIC.keys

SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "start": {"type": "NUMBER"},
            "end": {"type": "NUMBER"},
            "score": {"type": "INTEGER"},
            "category": {"type": "STRING"},
            "hook": {"type": "STRING"},
            "title": {"type": "STRING"},
            "description": {"type": "STRING"},
            "hashtags": {"type": "ARRAY", "items": {"type": "STRING"}},
            "highlight_words": {"type": "ARRAY", "items": {"type": "STRING"}},
            "reason": {"type": "STRING"},
            # Generated from the rubric so a promoted criterion cannot be missing from the schema the model is given.
            # `connection` and `trend` stay listed because a clip scored mid-rollout may still answer in those names.
            **{f"{key}_score": {"type": "INTEGER"}
               for key in (*RECORDED_DIMENSIONS, "connection", "trend")},
            **{f"{key}_comment": {"type": "STRING"}
               for key in (*RECORDED_DIMENSIONS, "connection", "trend")},
            # The two criteria that make a claim about the video must point at the span that supports it (G4.2).
            "relevance_start": {"type": "NUMBER"},
            "relevance_end": {"type": "NUMBER"},
            "payoff_start": {"type": "NUMBER"},
            "payoff_end": {"type": "NUMBER"},
        },
        "required": ["start", "end", "score", "hook", "title", "description", "hashtags", "reason"],
    },
}


# Recorded clips must identify the line that contains the moment's payoff.
RECORDED_SCHEMA = {
    **SCHEMA,
    "items": {
        **SCHEMA["items"],
        "properties": {**SCHEMA["items"]["properties"], "payoff_end": {"type": "NUMBER"}},
        "required": [*SCHEMA["items"]["required"], "payoff_end"],
    },
}
