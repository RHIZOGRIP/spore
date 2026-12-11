# documents — `exceljs`, `mammoth`, `officeparser`, `pdf-parse`, `pptxgenjs`, and `qpdf`, `pdftotext`, `pdftoppm`

Your programs can import these by name, no path, to read the documents work arrives in — xlsx,
docx, pptx, odt and PDF — and to write a spreadsheet or a slide deck. Run the program with `exec` or `wsexec` like any other. The last three, `qpdf`, `pdftotext` and `pdftoppm`, are
commands of this machine, not libraries. Each example
below is run by the plugin's own tests, against these versions, and the output shown is the
output you get.

A cell is not given the libraries: plugins are the root spore's alone.

### `exceljs` — read and write xlsx

```js
import ExcelJS from 'exceljs'
const wb = new ExcelJS.Workbook()
await wb.xlsx.readFile('data/stock.xlsx')
const rows = []
wb.getWorksheet('data').eachRow(row => rows.push(row.values.slice(1)))
console.log(JSON.stringify(rows))
```
```
[["name","qty"],["bolt",12]]
```

`row.values` is 1-based — index 0 is empty, hence the `slice(1)`. To write, `addWorksheet`,
`addRow`, then `await wb.xlsx.writeFile(path)`.

### `mammoth` — docx to text or HTML

```js
import mammoth from 'mammoth'
const { value, messages } = await mammoth.extractRawText({ path: 'data/report.docx' })
console.log(JSON.stringify({ text: value.trim(), warnings: messages.length }))
```
```
{"text":"Quarterly review","warnings":0}
```

`convertToHtml` and `convertToMarkdown` take the same argument and return the same shape.

### `officeparser` — text out of docx, xlsx, pptx, odt, pdf

```js
import { parseOffice } from 'officeparser'
const doc = await parseOffice('data/stock.xlsx')
console.log(JSON.stringify({ type: doc.type, text: (await doc.to('text')).value.trim() }))
```
```
{"type":"xlsx","text":"name\tqty\nbolt\t12"}
```

It resolves to a document object, not a string — `await doc.to('text')` and take `.value`; a
sheet comes out one row per line, cells separated by tabs. One call handles every format it
knows, which is what to use when you do not know which you were given.

### `pdf-parse` — text out of a PDF

```js
import { readFileSync } from 'node:fs'
import { PDFParse } from 'pdf-parse'
const parser = new PDFParse({ data: new Uint8Array(readFileSync('data/invoice.pdf')) })
const result = await parser.getText()
console.log(JSON.stringify({ pages: result.pages.length, text: result.text.trim() }))
await parser.destroy()
```
```
{"pages":1,"text":"Invoice 42 total 118.30\n\n-- 1 of 1 --"}
```

A class, not a function. The text carries a `-- n of m --` marker between pages; strip it
if you are matching against the content.

### `pptxgenjs` — write a slide deck

```js
import { statSync } from 'node:fs'
import PptxGenJS from 'pptxgenjs'
const pres = new PptxGenJS()
pres.layout = 'LAYOUT_WIDE'
pres.addSlide().addText('Quarterly review', { x: 0.5, y: 2.5, w: 12.3, h: 1.5, fontSize: 40, bold: true, align: 'center' })
const stock = pres.addSlide()
stock.addText('Stock', { x: 0.5, y: 0.3, w: 12.3, h: 0.8, fontSize: 28 })
stock.addTable([[{ text: 'name', options: { bold: true } }, { text: 'qty', options: { bold: true } }], ['bolt', '12']], { x: 0.5, y: 1.3, w: 6 })
const file = await pres.writeFile({ fileName: 'data/deck.pptx' })
console.log(JSON.stringify({ file, written: statSync(file).size > 0 }))
```
```
{"file":"data/deck.pptx","written":true}
```

Positions and sizes are inches; `LAYOUT_WIDE` is 13.33 × 7.5. `writeFile` resolves to the path
it wrote. A slide also takes `addImage({ path, x, y, w, h })` and `addShape`.

### `qpdf` — split, merge, rotate and unlock a PDF

```sh
qpdf --empty --pages data/invoice.pdf data/invoice.pdf -- data/twice.pdf
qpdf --show-npages data/twice.pdf
qpdf data/twice.pdf --pages . 2 -- data/second.pdf
qpdf --show-npages data/second.pdf
```
```
2
1
```

A command, run with `exec`: it changes how a PDF is put together and never what a page says, so
text still comes out through `pdf-parse`. `--pages <file> <range> … --` takes pages from any
number of files, `.` being the input; a range is `1-3,7`, `z` the last page, `r1` the last
counted from the end. `--rotate=+90:2-4` turns pages, `--decrypt` with `--password=<p>` writes
an unlocked copy, and `--is-encrypted` answers by its exit code, 0 for yes and 2 for no. Exit 3
means done, with warnings on stderr about a file it had to repair; 2 means it failed.

### `pdftotext`, `pdftoppm` — a PDF's text as laid out, and a page as a picture

```sh
pdftoppm -png -r 100 -f 1 -l 1 -singlefile data/invoice.pdf data/page
ls data/page.png
pdftotext -layout data/invoice.pdf -
```
```
data/page.png
Invoice 42 total 118.30
```

Commands, run with `exec`. `pdftotext -layout` keeps columns and tables side by side where
`pdf-parse` gives one run of text; `-f` and `-l` name the first and last page, and `-` writes to
stdout, each page ended by a form feed (`\f`). A PDF that gives no text is a scan: render its pages with `pdftoppm` and `read` each
picture. `-r` is dots per inch, 100 to 150 being enough to read a page; `-singlefile` writes
`<name>.png` for one page, and without it each page is `<name>-<n>.png`, `<n>` padded to the
width of the page count.
