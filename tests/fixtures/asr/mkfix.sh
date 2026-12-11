set -e
# Known text, synthesised: the reference transcript is exact BY CONSTRUCTION rather than a human transcription we do not
# have, and it is not invented prose either - the words below are the words that are spoken.
espeak-ng -v en-us -s 150 -w /tmp/en.wav "the octopus escaped the tank and nobody noticed"
ffmpeg -y -v error -i /tmp/en.wav -ar 16000 -ac 1 "$1/english-speech/audio.wav"

espeak-ng -v fr -s 150 -w /tmp/fr.wav "bonjour tout le monde ceci est un test de transcription"
ffmpeg -y -v error -i /tmp/fr.wav -ar 16000 -ac 1 "$1/multilingual/audio.wav"

ffmpeg -y -v error -f lavfi -i "anullsrc=r=16000:cl=mono" -t 3 "$1/silent/audio.wav"
