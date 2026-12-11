# @rhizogrip/spore-plugin-documents

Documents for spores: [exceljs](https://github.com/exceljs/exceljs),
[mammoth](https://github.com/mwilliamson/mammoth.js),
[officeparser](https://officeparser.harshankur.com),
[pdf-parse](https://mehmet-kozan.github.io/pdf-parse/) and
[pptxgenjs](https://gitbrent.github.io/PptxGenJS/), importable by the programs an agent writes — to
read xlsx, docx, pptx, odt and PDF, and to write xlsx and pptx. With them, the reference shows the
agent [qpdf](https://qpdf.sourceforge.io), to split, merge, rotate and unlock a PDF, and
[poppler](https://poppler.freedesktop.org)'s `pdftotext` and `pdftoppm`, for text as it is laid out
and a page as a picture.

A plugin for [spore](https://rhizogrip.com); all of them:
[rhizogrip.com/plugins](https://rhizogrip.com/plugins).

```
npm i -g @rhizogrip/spore-plugin-documents
spore plugin allow documents
```

The machine must have `qpdf`, `pdftotext` and `pdftoppm`, which npm does not install:
`apt install qpdf poppler-utils` on Debian or Ubuntu, `dnf install qpdf poppler-utils` on Fedora. Without it the plugin is refused, when it is allowed and at each turn,
naming what is missing. It needs spore 1.79 or later.

A spore uses it once its `spore.cmk` says `plugins: [documents]`. Its workspace then has each
library under `node_modules/`, which its programs import by name, and `plugins/documents.md`,
one worked example per library. A cell is not given them.

It is a large install: these libraries bring two PDF engines, each with a native canvas, and an
OCR engine.

## License

Apache-2.0
