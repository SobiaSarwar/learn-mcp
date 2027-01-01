# Step 04 notes: Adding Authorization with Better Auth and D1

Live server: https://learn-mcp-step-04.sobia-builds.workers.dev/mcp
Route: Semester edition (class FDE-02)
Hours: in class 1 · at home 4 · total 5
Defence video:

## What I built and how to run it

in step 3 my notes were open to all now the are only accessible to the the person to whome allowed by my server via sighn in method

_Written with Claude:_

Run these from the `step-04-auth` folder (Node.js 24). First, for local use, copy `.dev.vars.example` to `.dev.vars` and put your own long random value in it.

```bash
npm install
npm run dev
npm run typecheck
npm test
npm run check
npm run deploy
```

## My decisions

(The labels in bold are written with Claude. The words in quotation marks are mine.)

- **Who may create an account:** "anyone with link bcoz new customers easy to connect"
- **Email invitations now or later (later was the 2nd option):** "2nd option is good for safety"
- **An admin is changed to member while still connected:** "as ali is changed from admin to member the server should not show"
- **Turning off the old way for apps to register (Dynamic Client Registration):** "i turned old way off becoz both the apps are using new way and old way is open some strangers can use it doubtfully."

## Practice

Practice: 1 D, 2 B, 3 C, 4 C, 5 C, 6 A, 7 D, 8 A, 9 D, 10 C, 11 D, 12 B, 13 B, 14 B, 15 D

## Reflection

- What I learned: befor e this i did not know that i can creat a sign in in page with AI ,
- What was hard, and how I got past it: it was hard to creat a sign in page by my own and claude helped me .
- What I will learn next on my own: i will learn to creat a server online
