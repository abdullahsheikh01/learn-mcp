# Step 08 notes: Search by Meaning with pgvector

Live server: https://learn-mcp-step-08.abdullah6601.workers.dev/mcp

## What I Built and How to Run It

I added a new feature to the server that allows it to search based on the meaning of a question instead of just matching exact words.

For example, if someone asks, "Can I give a 15% discount to a new customer?", the server can find the correct rule from the company's policy documents, even if the question is written differently from the document.

It also provides the document name and line number where the answer was found. If there is no matching rule in the company's policies, it clearly says that the policies don't cover that question instead of making up an answer.

### What I Built

In this step, I added semantic search to the multi-tenant Stockroom server from Step 7.

Before this, the server could only answer questions using information from database tables. Now, it can also search through each company's own policy documents and answer questions based on their content.

For example, someone can ask, "Can I give a 15% discount to a new customer?" and the server can find the related discount rule even if the document uses different wording.

I built this feature using four main parts:

Passages and embeddings: Each policy document is divided into separate passages, with one passage for each numbered rule. Then, the bge-m3 model on Workers AI converts each passage into 1,024 numbers called an embedding. These embeddings are stored in Neon using pgvector inside the policy_passages table, along with the document name and line number. I also added descriptions and embeddings for products.
search_sales_policy (read-only): This tool converts the user's question into an embedding using the same model. It then finds the three closest matching policy passages for the signed-in company and returns their document names, line numbers and similarity scores. If no result gets a score of at least 0.55, it returns abstained: true. This tells the model that the policies don't cover the question, so it doesn't give users an incorrect answer.
find_products (read-only): This tool helps users find products by describing what they are used for. For example, someone can search for "good for frying" and find suitable products. I also added keyword search, so exact details like 950g can still be found even if they don't match the product description.
add_policy_document (admin only): This tool allows admins to add or replace company policy documents. It splits the document into rules, creates embeddings and replaces the old version with the new one in a single transaction. Regular members get a 403-style error if they try to use it. It also gives clear errors if a document is too large or doesn't contain any rules.

All searches run inside the Step 6 transaction that sets the company, with forced row-level security enabled. This makes sure one company can never access another company's policy information.

The same system works with both the shared database and the dedicated database. I also added tests to check that data stays separated between companies.

For retrieval testing, I created a fixed set of 12 questions in evals/retrieval.json. CI runs these tests and fails if the search results become worse.

How to Run It

Run these commands from your terminal:

bash
cd step-08-semantic-search-pgvector

npm install

npm run dev             # Starts the Worker locally (cf dev)

npm run typecheck       # Checks the TypeScript code

npm test                # Runs tests in the Workers runtime using the test embedder (no network needed)

npm run db:migrate:all -- --env-file .dev.vars.step-08
                        # Runs migrations on both shared and dedicated databases

npm run embed -- --set cedar --org <organization-id>
                        # Splits, embeds and loads a company's policies (needs .dev.vars.embed)

npm run eval:retrieval  # Tests how well semantic search works

npm run eval:product-codes
                        # Compares semantic search, keyword search and both together

npm run deploy          # Deploys learn-mcp-step-08

All secrets and database connection strings are stored in git-ignored files:

.dev.vars
.dev.vars.step-08
.dev.vars.embed

The Workers AI token is named WORKERS_AI_API_TOKEN instead of CLOUDFLARE_API_TOKEN. This is because cf uses that name for deployment, so keeping them separate avoids conflicts.

Retrieval Results

I tested the search system using the real @cf/baai/bge-m3 model with the 12 questions in evals/retrieval.json (six questions for each company).

Here are the results:

Correct answers found in the top three results: 10/10
Correctly identified questions with no policy answer: 2/2
Similarity threshold used: 0.55

Why I chose 0.55:

The lowest score for a correct result was 0.66, while the highest score for an unrelated result was 0.43.

I tested different thresholds between 0.45 and 0.65, and they all gave the same results: 10/10 correct matches and 2/2 correct abstentions.

So, I chose 0.55 because it sits in the middle and gives some room on both sides.

When I lowered the threshold below 0.40, questions about the dress code and courier rules stopped being rejected. When I increased it to 0.70, some correct answers started getting missed, dropping the results to 6/10.

CI runs the same tests using a test embedder, so it doesn't need an internet connection or Cloudflare login. It also checks that the results don't drop below the minimum values of 10 correct matches and 2 correct abstentions.

I also tested the failure condition by setting an impossible minimum and confirmed that CI failed as expected.

Choices I Made
One passage per rule: I decided to keep each rule separate instead of splitting documents after every few characters. This makes sure the search result, citation and answer all refer to the same rule. If multiple rules were mixed together, the model could combine them and give confusing answers.
Using the original line numbers: I kept the actual line numbers from the policy files. This makes it easier for a manager to open something like discounts.md, line 5 and quickly check the original rule.
Using a similarity threshold: I didn't want the server to always return the closest result, even when it wasn't relevant. That's why I added the 0.55 threshold. If nothing matches well enough, the server simply says that the policies don't cover the question.
Using the same embedding model: I used the same bge-m3 model for both the questions and policy passages. Different models create embeddings that can't be compared properly. I also store the model name with every embedding. If the stored documents use another model, the server asks the user to run npm run embed again.
Keeping company data separate: All searches run inside forTenant. The company ID comes from the verified login token, not from user input. I also enabled forced row-level security on the new tables. This adds another layer of protection to make sure companies can't access each other's data. The same code works for dedicated databases too.
Combining semantic and keyword search for products: During testing, semantic search ranked the 950g tea product fifth because its size was in the product name rather than the description. Keyword search found it first. So, I combined both search methods using reciprocal rank fusion. After combining them, all four product-code questions appeared first. I didn't add keyword search to policies because it wasn't needed for my policy questions.
Adding HNSW indexes: I created HNSW indexes to make searching faster when there are more records. Right now, with only 15 passages, PostgreSQL uses a normal scan that takes around 0.2 ms and gives exact results. I checked this using EXPLAIN. The indexes will become more useful when a company has thousands of policy passages. At that point, iterative scans or partitioning by company could help.
Using a test embedder: I used a separate test embedder for automated tests and CI. This means tests don't need internet access or a Cloudflare login. It only checks that everything is connected properly, while the actual search quality is tested separately using the real model.
Storage and cost: Storing 1,000 passages takes around 14 MB, including the table and HNSW index. This means Neon's free 0.5 GB storage can hold around 35,000 passages. Creating embeddings for 1,000 rules uses around 27 neurons, which is much lower than the free daily limit of 10,000 neurons.
Testing in Claude and ChatGPT

After deploying the server, I connected it to both Claude and ChatGPT and tested it using two different companies.

I used:

Abdullah Shaikh's company: Shared database with the cedar policy set.
Life Paradise's company: Dedicated database with the harbor policy set.

I saved the screenshots of the tests as claude.png and chatgpt.png.

Here are the tests I performed:

Asking a policy question in my own words: I asked, "Can I give a 15% discount to a new customer?" Claude found the relevant rules from discounts.md, lines 3, 4 and 5, for the shared database. The rule said that the maximum discount for a first order is 10%. ChatGPT found the rules for the dedicated database, where the first-order discount is 3%, or 5% with approval.
Asking something not covered by the policies: I asked, "What is the dress code for the office on Fridays?" Both Claude and ChatGPT correctly said that the policies don't cover this question and suggested asking a manager. Neither made up a rule.
Searching for products by meaning: I asked, "Which product is good for frying?" Both apps found Sunflower Oil, Canola Oil and Banaspati Ghee from the correct company's product catalog.
Checking that company data stays separate: I asked both companies the same question: "How long do customers have to pay on credit?" The shared database returned 30 days from credit-terms.md, line 4, while the dedicated database returned 15 days.

This confirmed that semantic search works in both databases and that each company only gets answers from its own policies and product catalog.

## Practice questions

## Project defence

Defence video: https://youtu.be/IKDh03FAFMY

## Reflection

What I learned:
I learned that search doesn't compare words by their meaning directly. It compares numbers (vectors). So, the questions and passages need to be embedded using the same model. I also learned that before saying "the policy doesn't cover it," the threshold needs to be properly tested. I tested it with 12 questions and chose 0.55.

What was hard and how I got past it:
I kept getting connection timeouts with Neon in WSL. The tests were failing because of network issues, not because of my code. I ran them again, and they passed. During deployment, I got a secret error because the Worker hadn't been created yet. I fixed it using --secrets-file. I also took some time to understand why EXPLAIN wasn't using the HNSW index on a small table. It turns out there wasn't enough data, so a sequential scan was cheaper.

What I will learn next on my own:
I want to learn how to split larger documents into better passages and test the HNSW index with more than 1,000 passages. I also want to figure out how to adjust the threshold separately for each company.
