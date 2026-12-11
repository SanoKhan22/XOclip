set -e
apt-get update -qq >/dev/null 2>&1
apt-get install -y -qq espeak-ng >/dev/null 2>&1
espeak-ng -v en-us -s 150 -w /tmp/l1.wav "the octopus escaped the tank and nobody noticed"
espeak-ng -v en-gb -s 145 -w /tmp/l2.wav "so I told him that the whole run had collapsed again"
espeak-ng -v en-us -s 155 -w /tmp/l3.wav "and then the chat went completely silent for a moment"
espeak-ng -v en-gb -s 150 -w /tmp/l4.wav "we tried it a second time and the same thing happened"
ffmpeg -y -v error -i /tmp/l1.wav -i /tmp/l2.wav -i /tmp/l3.wav -i /tmp/l4.wav \
  -filter_complex "[0:a][1:a][2:a][3:a]concat=n=4:v=0:a=1[a]" -map "[a]" -ar 16000 -ac 1 /tmp/cycle.wav
ffmpeg -y -v error -stream_loop 8 -i /tmp/cycle.wav -t 90 -ar 16000 -ac 1 "$1/long-vod/audio.wav"
python /src/tests/fixtures/asr/mkref3.py "$1"
