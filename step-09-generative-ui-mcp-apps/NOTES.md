https://learn-mcp-step-09.abdullah6601.workers.dev/mcp

# Step 09: Generative UI with MCP Apps

## What I Built

I made three React widgets for my MCP server: an orders table, a monthly sales chart, and an order form. All of these work inside Claude and ChatGPT. I also made a read-only open_order_form tool that gives the form all the customer and product details it needs.

## Choices I Made

I used the standard MCP Apps APIs so that the same widgets could work on both Claude and ChatGPT without any extra hassle. Each widget is a separate HTML file that gets served as a ui:// resource.

I kept the orders table limited to 10 orders per page so it doesn't look too crowded and stays easy to read. The tools also return text, so even apps that don't support widgets can still give answers.

The widgets call tools through the host, which means every request gets checked against the company account that's currently signed in.

## How to Run It

First, run `npm install`, then set up your .dev.vars file using .dev.vars.example as a reference.

After that, run `npm run db:connector` to set up the database connector.

For local development, use `npm run dev`. To run the tests, use `npm test`, and when everything is ready, use `npm run deploy` to publish it.

The best part is that the widgets build automatically before deployment, so there's no need to build them separately.

## Differences Between Claude and ChatGPT

I noticed a few differences while testing both platforms.

Claude gave just one short line below the orders table, while ChatGPT showed a proper summary. ChatGPT also displayed a scrollbar on the sales chart.

So yeah, even though the same widgets work on both platforms, their behaviour and UI aren't exactly the same.

## Reflection
- What I learned: I learned how a tool connects with a screen and how a widget can call a tool back to get the required data.
- What was challenging and how I fixed it: The model kept repeating the orders even when the table was already showing them. I fixed this by adding an instruction telling it not to repeat the orders when the table is visible.
- What I want to learn next: I want to explore how to create screens by combining different approved components and make the overall UI experience better.