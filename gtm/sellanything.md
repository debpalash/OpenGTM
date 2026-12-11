# OpenGTM: SellAnything

**Describe what you sell. Approve what it does. See the bill first.**

## The story

Every business has something to sell and the same hard questions behind it: who buys this, where do I find them, and what do I say? Today the answer is six subscriptions, a spreadsheet and a lot of guessing.

OpenGTM answers those questions for you. Tell it what you sell, in one sentence. Its agent comes back with a plan: the kinds of companies that buy it, where to find them, the signals that show they are ready, and what to say to them. Every suggestion comes with its sources, so you can see why.

Then it does the legwork, and it does it your way. You see what a run will cost before a cent is spent. Nothing is sent until you approve it. The rules that keep you out of trouble are built into the product, so you can hand the work to an agent without handing over your reputation. It runs on your own server, with your own keys, and the code is open.

That is SellAnything: software, services, equipment, local services, anything you sell to businesses.

## Why now

Selling with AI has split into two camps, and both have lost people's trust.

The first camp promised AI sales reps that work on their own. They sent at volume, and buyers started blocking them. A former 11x employee told [TechCrunch](https://techcrunch.com/2025/03/24/a16z-and-benchmark-backed-11x-has-been-claiming-customers-it-doesnt-have) the company was losing 70 to 80 percent of its customers. SaaStr's Jason Lemkin [blocks several AI sales emails a week](https://www.saastr.com/could-block-be-the-death-of-the-ai-sdr): "There's no downside to blocking the mediocre ones."

The second camp built powerful data tools that only specialists can drive, priced in credits that are hard to predict. Clay is the best known.

Nobody has built the obvious middle: an agent that does the research and the drafting, a person who makes the calls, and a bill you can see in advance. That is the space OpenGTM takes.

## What makes it different

**The bill comes first.** Every run shows its cost range before it starts, and a spending limit stops it if it runs over. Nobody else leads with this.

**You stay in charge.** The agent proposes and you approve. That is the line between a useful assistant and a spam machine.

**Safety is built in, not promised.** OpenGTM refuses things that get senders fined or banned: cold email to countries that require consent, cold text messages and automated LinkedIn messaging. These rules live in the product, so they apply no matter what an agent is asked to do.

**It is yours.** Open source, self-hosted, and your own API keys. Every piece of data shows where it came from.

## Why it gets stronger over time

The code is open, so anyone can copy it. What is hard to copy grows with every user.

**A shared library of offer profiles.** Each time someone sells a new kind of product, they can share its profile: who buys it, where to find them and which messages work. The hundredth seller starts where the first ninety-nine left off.

**Trust.** Safety rules cost spam tools sending volume, so they will not copy them. Every rule we add makes OpenGTM the safer tool to give an agent.

**Sources for every market.** Each new kind of seller brings new places to find buyers: maps, public directories, registries and job boards.

## The demo: "Name a product. Get a plan, not a blast."

In about 90 seconds:

1. Someone types: "Scheduling software for independent physiotherapy clinics in the US."
2. The agent proposes the buyers, where to find them, the signals to watch and two ways to pitch it, each with sources.
3. The cost appears before anything runs, with the limit beside it. They click approve.
4. Fifty matching clinics arrive, and every detail shows where it came from.
5. Five draft emails wait for approval. One contact in Germany is blocked, with the reason shown.
6. The final screen shows what was spent, that nothing was sent, and the five drafts waiting for a person.

We record it twice, once for software and once for a physical product, so "anything" is shown, not claimed. Anyone can rerun the demo on their own keys.

## Honest about the limits

SellAnything is for selling to businesses. It is not for selling to consumers: reaching people at home needs their consent, and that calls for newsletters, communities and ads, not lead lists. Saying so up front earns more trust than any slogan.

## What we need to build

Much of the engine exists today: finding companies and people, filling in their details from several providers, finding and checking email addresses, buying signals, sending with unsubscribe handling, and an agent connection with tight permissions. Four things stand between that and the story above.

1. **An approval step on every cold email.** Right now an agent with write access can start an email sequence without a person approving each message. That has to close first, or the safety story isn't true.
2. **"What do you sell?" as the starting point.** A place to describe your offer, an agent that turns it into a buyer profile and a plan, and scoring that uses your profile instead of a fixed one.
3. **Country and business-type rules in the product.** Block countries that require consent, and refuse to email UK sole traders, who are protected like consumers.
4. **Smooth agent setup.** Support for the newest way AI tools connect, one-click setup for Claude, Cursor and similar tools, and the actions an agent needs to run the whole process.

## Timeline

**First 30 days: ready to launch**
- Approval step on every cold email
- Country rules, starting with Germany and Austria
- "What do you sell?" and agent-written buyer profiles
- Replies stop a sequence automatically; unsubscribes are honoured everywhere
- Five to ten starter profiles across software, agencies, local services and physical goods
- The demo, recorded and runnable
- One-click setup for popular AI tools

**Days 31 to 60: broader reach**
- Business-type and consent-expiry rules
- Sources organised by industry and country, with the agent picking the right ones
- A hand-off to a person, with a short brief on each lead
- A public library where people share offer profiles

**Days 61 to 90: getting smarter**
- Learning from replies: which buyers, messages and sources work
- Mailbox health checks and a spending limit across the whole workspace
- Better sources for physical goods: distributors and buyers' purchasing teams
- A compliance report you can export

## Who it serves

| Seller | At launch | By day 90 |
| --- | --- | --- |
| Software and SaaS | Best fit | Yes |
| Agencies and services | Yes | Yes |
| Local services | Yes | Yes |
| Physical goods sold to businesses | Partly | Yes |
| Consumer products | No | No |

## Decisions

Decided on 6 December 2026:

1. **Headline:** "Describe what you sell. Approve what it does. See the bill first."
2. **Consumer selling** is out of scope, and we say so in public.
3. **Timing:** we launch once the first 30 days of work ship, because the approval step is what makes the story true.
4. **Building has started**, approval step first.

## Sources

Checked on 6 December 2026.

- [TechCrunch on 11x](https://techcrunch.com/2025/03/24/a16z-and-benchmark-backed-11x-has-been-claiming-customers-it-doesnt-have)
- [SaaStr on blocking AI sales emails](https://www.saastr.com/could-block-be-the-death-of-the-ai-sdr)
- [Clay](https://www.clay.com) · [Apollo](https://www.apollo.io/pricing) · [Unify](https://www.unifygtm.com) · [11x](https://www.11x.ai) · [Artisan](https://www.artisan.co) · [Instantly](https://instantly.ai/pricing) · [Smartlead](https://www.smartlead.ai/pricing) · [lemlist](https://www.lemlist.com) · [Common Room](https://www.commonroom.io) · [Attio](https://attio.com) · [Persana](https://www.persana.ai)
- Our own rules: [Rules of engagement](RULES-OF-ENGAGEMENT.md)
