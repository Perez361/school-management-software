# The server's answers are described once, and checked only in tests

What each route answers is described in one place, `packages/shared/src/answers.ts`. The desktop and the parents' app take their types from it. The server's tests check every answer they get against it, to the field: nothing missing and nothing extra. Before this, each app kept its own handwritten copy of what it expected. In December 2026 ten of the desktop's descriptions were wrong. No screen used the wrong parts yet, and nothing would have shown it if one had.

## Considered options

- **Check answers on the live server too** (Fastify can do it from the same description). Then a mistake in a description, such as a field that turns out to be empty now and then, would stop a school from opening a page that works. It would also make every list slower.
- **Check them in the apps as they arrive.** The same risk, on computers and phones we can't update at once.
- **Take the types from the server's code.** Its queries give dates as dates and statuses as any text, so the types would describe the server's variables, not what is sent.

## Consequences

- Changing an answer means changing its description in the same change; otherwise the server's tests fail. If an app still needs the old form, that app no longer compiles.
- A new route fails the tests until it is described, and so does a description whose route is gone.
- An answer that no test asks for is described but not checked. A new route needs a test that asks for it.
- A field added after the apps are in use is marked `added`: the tests require it, and to the apps it is optional, because an answer kept on a computer or phone from before may lack it.
- This compares the server with the apps in the same code. It doesn't protect a version already installed at a school from a later server. That starts with the first release: keep the description of each released version, and test the server against it as well.
