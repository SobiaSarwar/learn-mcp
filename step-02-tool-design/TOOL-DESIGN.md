# A bad tool and a good tool

Both tools are meant to save a note about a customer. The bad one is in `src/bad-tool-example.ts`, and the server never uses it. The good one is `create_note` in `src/index.ts`.

|              | Bad: `do_it`                      | Good: `create_note`                                      |
| ------------ | --------------------------------- | -------------------------------------------------------- |
| Name         | Could mean anything               | Says the action and the thing                            |
| Description  | None                              | Says what it does and when to use it                     |
| Inputs       | One optional `data` with no limit | `customer` and `text`, both required, with length limits |
| Safety signs | None, so the app must guess       | Says that it changes data but destroys nothing           |
| Answer       | "ok"                              | The saved note with its ID                               |

A rep types: "Ali at Karachi Foods wants a price list on Friday. Save this."

- **With `do_it`:** nothing in the label matches "save" or "customer", so the model may never pick it. If it does, it has to guess what `data` means, and it could even send nothing. The answer "ok" gives it no ID to open the note later.
- **With `create_note`:** the label matches the request, the inputs show where the customer and the text go, and the answer gives the ID for the next step.

The model never sees the code. It sees only the name, the description and the inputs, so a tool with a bad label fails even when its code works.
