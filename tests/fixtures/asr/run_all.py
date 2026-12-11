"""Run every fixture case through every declared engine and print the table as JSON."""
import json, sys
sys.path.insert(0, "/src")
sys.path.insert(0, "/src/tests")
from asr_bakeoff import run
print(json.dumps(run(), indent=2))
