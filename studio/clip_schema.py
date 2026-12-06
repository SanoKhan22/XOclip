"""Structured response requested from the clip selection model."""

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
            "hook_score": {"type": "INTEGER"},
            "coherence_score": {"type": "INTEGER"},
            "connection_score": {"type": "INTEGER"},
            "trend_score": {"type": "INTEGER"},
            "hook_comment": {"type": "STRING"},
            "coherence_comment": {"type": "STRING"},
            "connection_comment": {"type": "STRING"},
            "trend_comment": {"type": "STRING"},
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
