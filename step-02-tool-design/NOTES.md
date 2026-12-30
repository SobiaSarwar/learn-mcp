# Step 02 notes: Designing Good Tools

Live server: https://learn-mcp-step-02.sobia-builds.workers.dev/mcp

Route: Semester edition (class FDE-02)

Hours: in class 1 · at home 2.5 · total 3.5

## What I built and how to run it

my server can use tools to make notes read notes list them and delete them ,i can also connectto different apps

Run these from the `step-02-tool-design` folder (Node.js 24):

```bash
npm install
npm run dev
npm run typecheck
npm test
npm run check
npm run deploy
```

`TOOL-DESIGN.md` compares a bad tool with a good one.

## My decisions

- The `create_note` description says that the notebook is shared: "if it is in notebook other workers on stock room can read it"
- `delete_note` carries a warning sign (`destructiveHint`), so the app can ask the user first: "you cant delete before getting permission"

## Practice

Practice: 1 A, 2 C, 3 A, 4 B, 5 C, 6 A, 7 D, 8 B, 9 B, 10 B, 11 A, 12 D, 13 D, 14 A, 15 D

## Reflection

- What I learned: i learned that in shared notebook description of tools must be understandable and clear. share tools at claudflare can b accessed any linked app
- What was hard, and how I got past it: a tool label verses its description was difficuilt. the test where sana note went to claude s memory
- What I will learn next on my own: safety signs
