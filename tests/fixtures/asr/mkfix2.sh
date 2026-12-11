set -e
D="$1"

# NOISY: real speech with real noise mixed in, at a stated SNR. Noise alone would measure the noise, so the speech is the
# same known sentence and the degradation is the only variable.
espeak-ng -v en-us -s 150 -w /tmp/n_speech.wav "the octopus escaped the tank and nobody noticed"
ffmpeg -y -v error -i /tmp/n_speech.wav -f lavfi -i "anoisesrc=color=white:amplitude=0.15:duration=4" \
  -filter_complex "[0:a][1:a]amix=inputs=2:duration=first:weights=1 0.35[a]" -map "[a]" -ar 16000 -ac 1 "$D/noisy/audio.wav"

# MULTI-SPEAKER: two voices alternating, so a diarisation-aware engine has something to separate and a single-speaker one
# still has a fair transcript to score against.
espeak-ng -v en-us -s 150 -w /tmp/m1.wav "so I told him the octopus escaped"
espeak-ng -v en-gb -s 140 -w /tmp/m2.wav "and he said that is impossible"
ffmpeg -y -v error -i /tmp/m1.wav -i /tmp/m2.wav -filter_complex "[0:a][1:a]concat=n=2:v=0:a=1[a]" -map "[a]" -ar 16000 -ac 1 "$D/multi-speaker/audio.wav"

# LONG VOD: 90 s built by repeating the same known sentence, which is what makes it long-VOD (many windows) rather than a
# different content question.
ffmpeg -y -v error -stream_loop 24 -i "$D/english-speech/audio.wav" -t 90 -ar 16000 -ac 1 "$D/long-vod/audio.wav"
