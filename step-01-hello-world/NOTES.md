# Step 01 notes: Hello World: A Minimal Remote MCP Server on Cloudflare

Live server: https://learn-mcp-step-01.sobia-builds.workers.dev/mcp

Route: Semester edition (class FDE-02)

Hours: in class 0 · at home 5 · total 5

## What I built and how to run it

i built a server who will send greetings to the customers of stockroom ,my client.i will use it

Run every command from the `step-01-hello-world` folder. You need Node.js 24.

**Install the packages (first time only):**

```bash
npm install
```

**Run it on your computer:**

```bash
npm run dev
```

The server is then at `http://localhost:5173/mcp`. Press `Ctrl+C` to stop it.

**Try the tools by hand.** Keep the server running. In a second terminal, start the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector@2.20.0 --server-url http://localhost:5173/mcp --transport http --protocol-era modern
```

A page opens in the browser. Switch the server on, open **Tools**, pick a tool and click **Execute Tool**.

**Test it:**

```bash
npm run typecheck
npm test
npm run check
```

`typecheck` looks for type mistakes, `test` runs the automatic tests, and `check` looks at formatting and style.

**Deploy it:** sign in once and approve it in the browser, then deploy.

```bash
npx cf auth login
npm run deploy
```

The deploy prints the public address. Add `/mcp` to the end of it for Claude and ChatGPT.

## My decisions

i selected and typed my names and authorization to connect the server

## Practice

<!-- TO DO (laiba): your practice answers, given before you see the key. The practice-questions skill gives you this line. -->

## Reflection

- What I learned: i learn work with claude to make mcp servers. though i did not know much about mcp servers.
- What was hard, and how I got past it: all the things are new to me and every time i take help from claude.
- What I will learn next on my own: i will learn more about mcp servers.
