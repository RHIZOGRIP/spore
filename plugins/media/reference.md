# media — `ffmpeg` and `ffprobe`

Two commands of this machine, run with `exec` or `wsexec`: `ffprobe` says what an audio or video
file holds, `ffmpeg` cuts, converts and takes sound or frames out of it. The example below is run
by the plugin's own tests, and the output shown is the output you get.

```sh
ffmpeg -v error -f lavfi -i testsrc=duration=2:size=320x240:rate=10 -f lavfi -i sine=frequency=440:duration=2 data/clip.mp4
ffprobe -v error -show_entries stream=codec_type,codec_name -of csv=p=0 data/clip.mp4
ffmpeg -v error -i data/clip.mp4 -vn -ar 16000 -ac 1 data/sound.wav
ffprobe -v error -show_entries stream=codec_name,sample_rate,channels -of csv=p=0 data/sound.wav
ffmpeg -v error -ss 1 -i data/clip.mp4 -frames:v 1 data/frame.png
ffprobe -v error -show_entries stream=width,height -of csv=p=0 data/frame.png
```
```
h264,video
aac,audio
pcm_s16le,16000,1
320,240
```

The first line only makes a clip to work on. Always pass `-v error`: without it both print a
banner and progress on stderr, hundreds of lines for a long file. `ffmpeg` refuses to replace a
file that exists and waits for an answer it will not get, so write to a new name or pass `-y`.

- **What a file holds:** `ffprobe -v error -show_format -show_streams -of json <file>` gives
  duration, codecs, size and rate as JSON.
- **Sound for transcription:** `-vn -ar 16000 -ac 1 out.wav` drops the picture and writes mono at
  16 kHz, which speech models take.
- **A frame to look at:** `-ss <seconds> -i <file> -frames:v 1 out.png`, with `-ss` before `-i`
  so it seeks instead of decoding from the start. `read` then shows you the picture.
- **A part of a file:** `-ss <start> -t <length> -i <file> -c copy out.mp4` cuts without
  re-encoding, at the nearest keyframe; drop `-c copy` for an exact cut.

A long video takes minutes and a whole core: run it as a job when it would outlast the call.
