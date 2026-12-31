# Step 03 notes: Resources and Prompts

Live server: https://learn-mcp-step-03.sobia-builds.workers.dev/mcp

Route: Semester edition (class FDE-02)

Hours: in class 1 · at home 3 · total 4

## What I built and how to run it

i build a server which can list the notes with issues or problems separately, so that they can b view urgently. a rep can differentiate the notes and check them what they are saying

Run these from the `step-03-resources-and-prompts` folder (Node.js 24):

```bash
npm install
npm run dev
npm run typecheck
npm test
npm run check
npm run deploy
```

## My decisions

- What a person sees for each note in the menu: "name and dateand time"
- What an attached note contains (the customer and date on the first line, then the text): "2 bcoz i must know who is demanding what"
- What to type in the prompt's blank: "i wll add sumarize with issues"

## Why MCP prompts are rarely used today, and how a skill differs

_Written with Claude._

A person has to find a prompt in a menu and pick it. Many apps don't show prompts, or show them in different places, so people often never see them. The model can't start a prompt by itself. Prompts are still part of MCP, but many servers now share their "how to do this job" instructions as skills, which step 10 adds.

|                       | Prompt                                        | Skill over MCP                                                                   |
| --------------------- | --------------------------------------------- | -------------------------------------------------------------------------------- |
| Who picks it          | A person, from a menu                         | The model, when the job matches the skill's description                          |
| When it loads         | When the person picks it                      | The short description first, and the full instructions only when needed          |
| Across different apps | Depends on each app having a menu for prompts | Needs no prompt menu, but the app must support skills or let the model read them |

## Tool, resource or prompt?

_Written with Claude._

| Feature           | Type     | Why                                                                           |
| ----------------- | -------- | ----------------------------------------------------------------------------- |
| `create_note`     | Tool     | It changes data, and the model calls it when someone wants a note saved       |
| `list_notes`      | Tool     | The model needs it to look for notes by itself, page by page                  |
| `get_note`        | Tool     | The model needs it to read a note it has found                                |
| `delete_note`     | Tool     | It changes data. A resource can only be read, so it could never delete a note |
| `note://{id}`     | Resource | It is read-only, and a person or their app chooses which note to attach       |
| `summarize_notes` | Prompt   | It is a ready-made request that a person starts, and it changes nothing       |

Nothing should move. `get_note` and `note://{id}` give the same note, but the model picks the first and a person or app picks the second.

## How the Claude app shows resources and prompts (30 December 2026)

_Written with Claude, from Sobia's tests._

- **Resources, in the Chat part:** **+**, then **Plugins**, then **Files** lists the notes by customer, date and time. A chosen note arrives in the chat as an attached card (`claude.png`).
- **Prompt, in the Chat part:** searching in the **Plugins** box finds "Summarize customer notes", which asks for the tag. It also arrives as an attached card (`claude-prompt.png`). With the tag `issues`, Claude reported the Sun Bakery complaint and left out Hotel Lira's price list request.
- **In the Code part:** typing `/summarize` found no match, so the `/` menu did not list the prompt.
- **ChatGPT:** the `@` menu showed only the server's name, Stockroom Notes Step03, not the notes or the prompt. ChatGPT answered a question about the notes by using the server's tools (`chatgpt.png`).

## Practice

Practice: 1 C, 2 C, 3 A, 4 A, 5 A, 6 A, 7 C, 8 C, 9 A, 10 D, 11 A, 12 C, 13 A, 14 D, 15 D

## Reflection

- What I learned: i learned about tools resource and prompt and who decide .
- What was hard, and how I got past it: hard to find which is resource and tool and prompt and decider, claud help me to understand
- What I will learn next on my own: learn resource first
