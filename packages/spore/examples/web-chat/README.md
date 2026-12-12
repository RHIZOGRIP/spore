# A web chat on spore-api

A reference for the other side of the HTTP API: a server and a page that give one spore a web
chat using only [the API's routes](../../../../INTEGRATION.md#the-http-api). It imports nothing
from spore, reads no workspace file and folds no event. Read it; it is not a package and is not
published.

- `server.js` keeps the token and relays to the page. It sends a message (`POST …/messages`),
  follows the running turn (`GET …/live?follow=true`) and passes each line on as a server-sent
  event, delivers the answers addressed to its place (`GET …/outbox`, then `attempted` and
  `settled`), and offers continue, stop and a turn's files.
- `page.html` draws what it is sent: it replaces the view, appends to the answer, and shows
  Continue when the last answer's `ending` is not a finished one.

What an application changes: the conversation is kept in memory here, where it would be in the
application's database, and one page shares one conversation, where it would have its people.

```sh
SPORE_API_SOCKET=/run/spore/api.sock SPORE_API_TOKEN=… SPORE=support PLACE=web:demo node server.js
```

`PLACE` is where answers are addressed. Its kind — `web` here — must be one the token's caller
serves in `api.json`, since that is what lets it read and settle the outbox.
