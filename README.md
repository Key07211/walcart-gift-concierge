# WalCART Gift Concierge

A conversational AI gift assistant built on Walmart's live catalog. The shopper describes who the gift is for, an agent searches Walmart.com and returns single gifts and bundles that code has checked against the budget, the things to avoid and the delivery date, and the chosen gift comes with a greeting card ready to send.

**Second place** in the hackathon it was built for. Built in one week, December 5 to 11, 2026, by team WalCART.

The Gift Concierge prototype in this repository was designed and built by **Yuanjin Li** (University of California, Berkeley), a member of the team.

**[Open the static demo](https://Key07211.github.io/walcart-gift-concierge/)**: the three customer stories play in the browser from recorded data. No server, no keys, no sign-up.

> Student prototype, not an official Walmart product. It is not affiliated with or endorsed by Walmart.

![A gift chosen, wrapped and remembered, in one conversation](media/overview.png)

## The journey

1. **Entry.** A page laid out like Walmart.com's home page, with one addition: the WalCART banner and a Gifting link.
2. **A short conversation.** Four questions (who, occasion, budget, date) by typing, voice, quick-answer chips, a form or a photo. The questions come from the team's questionnaire configuration.
3. **Two sides of picks.** Single gifts on the left and bundles on the right, each led by one best choice. Every product shows its Walmart rating; Refresh swaps the alternatives in under a second without calling the AI again.
4. **Changes by chat.** "Cheaper", "more unusual", a photo of something they like, or a button on a product card.
5. **A card with the gift.** Choosing a gift drafts a greeting card. The picture, border, stickers, wording and sign-off can be changed; it can be copied, downloaded or emailed from the shopper's own Gmail.
6. **Remembered for next time.** A preference card keeps the recipient's interests, things to avoid and past gifts, so the next visit asks only the occasion, budget and date.
7. **A gift calendar.** Holidays, the recipient's dates and past gifts, with a reminder on the home page as a date comes near.

| | |
| --- | --- |
| ![The entry page](media/home.png) | ![The gift home with preference cards and stories](media/gift-home.png) |
| ![Picks: a top bundle with Trending labels](media/picks.png) | ![The greeting card editor](media/greeting-card.png) |
| ![The ending of a story](media/ending.png) | ![The gift calendar](media/calendar.png) |

## How it works

### The agent

![Code runs the process, Claude chooses and explains](media/agent.png)

- Claude Haiku with ten tools: `search_products`, `get_product_details`, `get_reviews`, `get_related_products`, `get_trending_gifts`, `check_topic_momentum`, `present_recommendations`, `present_message`, `update_brief`, `update_preference_card`.
- One run is limited to 10 model turns, 22 Walmart calls and 60 seconds. Tokens, cost and timing are recorded for every run; a full chat costs about half a cent.
- The predictable searches run in code before the first model call, and each pick is streamed to the page as soon as it passes the checks. The first picks appear about 30 seconds after the last answer (24 to 37 s measured).
- Without a key, or once the day's AI budget is spent, rule-based picks answer in the same shape.

### What code decides, and what the model decides

- **Hard filters, in code:** only real catalog items, within the budget, nothing the shopper said to avoid, nothing that would arrive late, no alcohol, tobacco, weapons or adult products.
- **Ranking, in code:** `rating × log10(10 + review count)`, plus 0.6 for items sold by Walmart. Products with fewer than ten reviews go last.
- **Choosing and explaining, by the model:** which qualified items to present and a reason of at most two sentences, tied to something the shopper said and using only facts a tool returned.
- **Bundles, by rules when the model returns too few:** no two items of one brand or kind, one item per interest where there is room, and a title that says what is inside.

### The Trending label

![How a product earns the Trending label](media/trending.png)

The label is never part of the ranking score and is not sent to the model; the agent sees the trend data only as a lead for what to search. Each source says only what was measured: Google search growth for the team's gift keywords (32 researched, 26 usable, 24 of them rising or in a rising category; valid for four weeks), Walmart's own best-seller list for the same search, and small TikTok and Instagram samples that describe but never create a label.

### Privacy

- The recipient's name, the ZIP code and any email address never reach the model.
- A card's recipient address is used for one message and is not stored, hashed or logged.
- Gmail is connected with the send-only scope. Only the refresh token is kept, sealed with AES-256-GCM.

### Delivery timing

The API gives no arrival date for a ZIP code, so the needed-by date works as rules: a week or less leaves out marketplace sellers, pre-orders and items stores do not carry; up to two weeks prefers items sold by Walmart.

## In numbers

| | |
| --- | --- |
| Iterations, each with a written spec and a review | 43 |
| Automated tests | 238 |
| Server | about 6,900 lines of JavaScript in 21 modules, 50 routes, 19 tables |
| Pages | about 4,700 lines of JavaScript and 1,100 of CSS, no framework, no build step |
| Runtime dependencies | 2 (Express, the Anthropic SDK) |
| Public demo | Google Cloud Run, 12 revisions, database backed up to Cloud Storage |
| Daily limits on the public demo | $10 of AI spend, 4,500 Walmart calls, 40 messages per account |

## What is in this repository

```
gift-concierge/          the prototype
  server/                Express app, the agent and its tools, Walmart client, cards, calendar, email, backup
  web/                   the pages (plain JavaScript and CSS) and the artwork
  static/                the static demo's stand-in server and its recorded data
  research/              the team's trend research, gift ideas by age, the three stories
  scripts/               data pipeline, deploy staging, the static demo's recorder and builder
  test/                  238 tests (node --test)
  README.md              the full technical notes, step by step
questionnaire_config.json  the team's questionnaire
media/                   pictures used on this page
```

The static demo is published from the `gh-pages` branch, which holds only the output of `npm run static`.

## Run the full prototype

Needs Node 22.5 or newer, a Walmart I/O Affiliate API application, and (for the live agent) an Anthropic API key. No keys are in this repository; `.env.example` lists what goes into your own `.env`.

```sh
cd gift-concierge
npm install
cp .env.example .env      # then fill in your own values
npm test
npm start                 # http://127.0.0.1:8790
```

Without a Claude key the app still runs on scripted questions and rule-based picks. The demo stories need `data/story-runs.json`, which `npm run data -- --record-stories` builds with your own keys; `gift-concierge/README.md` has the details, including deployment to Cloud Run.

## The static demo

`npm run static` turns the pages into plain files. A small script in the browser answers the page's requests from data recorded while the three stories played against the real app, so everything the stories show is what the prototype produced.

- **Works:** the entry page, the gift home, the three stories from first question to sent card, their chats and preference cards, the calendar, My data and the QA page.
- **Does not work, by design:** new chats, changes by chat, Refresh, saving, and email. Each says so in one line.
- **Product data** (names, prices, ratings, pictures) was recorded on December 12, 2026 and has changed since. Reviews show the rating and count only.

## Limits

- Sign-in has no password, and checkout is a demonstration: no order is placed. Buying happens at Walmart.com.
- The trend research covers one window (November 1 to 22, 2026).
- There was no test with real shoppers and there are no business metrics.
- Artwork (backgrounds, greeting cards, card designs) was generated with AI.

## Credits

- **Yuanjin Li**, University of California, Berkeley: product design and the Gift Concierge prototype in this repository (the conversation, the agent and its checks, the cards, the calendar, the phone layout, deployment, and this static demo).
- **Team WalCART.** The questionnaire, the trend research, the gift ideas by age, the social samples and the three story scenarios are the team's work; the team's repository is [christinel012/WalCART](https://github.com/christinel012/WalCART). This repository is Yuanjin Li's copy of the Gift Concierge prototype, with this write-up and the static demo added.
- **Built with AI coding agents** (Claude Code): each step was specified, implemented by an agent, and reviewed with tests and browser screenshots before it was accepted.

## Licence and data

Code is under the MIT licence (see `LICENSE`).

Product names, prices, ratings and pictures in `gift-concierge/static/demo-data.js` and in the screenshots are Walmart.com data, retrieved through the Walmart I/O Affiliate API on December 12, 2026 and shown only to demonstrate the prototype. Walmart, the spark logo and product brands are trademarks of their owners. If you are a rights holder and would like something removed, please open an issue.
