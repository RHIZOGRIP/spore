# @rhizogrip/spore-plugin-media

Audio and video for spores: [ffmpeg and ffprobe](https://ffmpeg.org), as the machine has them,
with a reference that shows the agent how to read what a file holds, take the sound or a frame out
of a video, and cut or convert one.

A plugin for [spore](https://rhizogrip.com); all of them:
[rhizogrip.com/plugins](https://rhizogrip.com/plugins).

```
npm i -g @rhizogrip/spore-plugin-media
spore plugin allow media
```

The plugin brings no program. The machine must have `ffmpeg` and `ffprobe`, which npm does not
install: `apt install ffmpeg` on Debian or Ubuntu. Without them the plugin is refused, when it is
allowed and at each turn, naming what is missing. It needs spore 1.79 or later.

A spore uses it once its `spore.cmk` says `plugins: [media]`. Its workspace then has
`plugins/media.md`, the reference.

## License

Apache-2.0
