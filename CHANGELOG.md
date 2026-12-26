# What's new in Tinihero

Newest first. Written from Tinihero's git history in plain English. Tinihero shows this page under the gear menu > What's new.

## Dec 26, 2026 · Calmer and simpler
- If a project changes a connector, switch it back on to use the new version.
- Dark and light switch at once now, with no animation, also when you click fast.
- When you point at a row or a button, the highlight fades in evenly and fills every corner. It no longer grows from the middle.
- Settings > Subscriptions: every AI looks the same and says it in a few words.
- Add workspace has its form back: pick the folder, give it a name and choose an icon. The folder button under the message box still only picks a folder.
- "Needs you" is quieter when there is nothing to do.

## Dec 25, 2026 · A new welcome that finds your AI
- Opening Tinihero for the first time takes three short pages: your name and dark or light, your AI, and a Hero if you want one.
- It looks by itself for what is already on your computer: Claude, ChatGPT, Google AI, Kimi, Copilot, Ollama and LM Studio. What is logged in or running is connected right away, with all its models. The rest has one button.
- Found an API key? It is shown as "Key found" and only used when you click "Use it".
- The small x makes Tinihero stop using an AI. It never logs you out of the program itself.
- Not sure what you have? "Set up with Tinihero" is a chat that connects everything with you, also when nothing is connected yet.
- If Claude wants a fresh login later, the chat says so with one button, and your message goes out after it.
- Tinihero always starts on a chat now, also after you made a Hero. Your Heroes wait in the sidebar.
- Giving your Heroes their own computer has new, simpler pages: the address and the sign-in are together, and you can always go back to this computer.
- If you already use Tinihero, you don't see the welcome.

## Dec 25, 2026 · A new address for downloads
- Tinihero's downloads have a new address: github.com/matixacik-cell/tinihero. Updates keep coming by themselves.

## Dec 25, 2026 · Sub-agents for DeepSeek and the other API models
- DeepSeek and every model you use with an API key can now hand part of a job to sub-agents, like Claude and ChatGPT do. The model decides by itself, and up to four work at the same time.
- Each one is a single step in the chat. When it is done, click it to read its report.
- They work with the same model, folder and permissions as the chat. With Ask for approval, their questions come up in the chat. Stop ends them all. What they use counts into the chat.

## Dec 25, 2026 · Helpers are gone
- DeepSeek and the other API models no longer start Helpers, and their settings page is gone. Claude and ChatGPT keep their own sub-agents, as before.
- Your old helper chats are still there as normal chats. If a Helper changed files and you never pressed Apply, nothing was deleted: its chat says which folder and git branch they are in.
- Skills is no longer a page in Settings. Search Settings for skills or MCP and it opens Skills in the app. About lost two rows meant for developers.
## Dec 25, 2026 · Many more models
- "Connect a model" opens the model menu itself. Gemini, Grok, Mistral and Groq now stand next to the others, and OpenRouter, Together AI, Fireworks AI, Perplexity and Cerebras wait under "More makers". You connect any of them right there.
- A key shows every model its maker offers for chats, newest first, and new ones appear by themselves. Each maker shows four, "Show all" opens the rest, and search looks through everything.
- OpenRouter has a longer list of what people use now, and "All models" opens its whole catalogue with a "Free" filter.
- Your own server, like Ollama or LM Studio, now lists every chat model it has, not only the one you typed.
- Fixed: chats with a Mistral key, and with some Fireworks AI models, always failed. They work now.

## Dec 25, 2026 · Log in with Claude in one click
- "Log in with Claude" opens Claude's own login page in your browser, and the row says Ready by itself when you are done. No terminal. If the page shows a code, paste it into the row.
- No Claude Code on your computer? The same button gets it from Anthropic first. It is a big download, so it shows how far it is.
- You find it in the welcome, in Settings > Subscriptions and in the model menu. Your login stays with Claude Code; Tinihero never sees it.

## Dec 25, 2026 · Meet your Heroes
- With no Hero yet, the Heroes page now shows the crew itself: eight big Heroes, each busy with something. Point at one to see its job and click it to take it on.
- The grey one is yours. It sleeps until you make it: you pick its look and its job.

## Dec 25, 2026 · Fewer settings
- Settings lost the choices hardly anyone needs. Task monitor, Dynamic Island and Connectors no longer have a page of their own.
- The two switches for the Dynamic Island are in Appearance now, and "Open the task monitor on longer jobs" is in General. Search Settings for connectors and it opens Skills > MCP.
- Gone: the switches for each part of the task monitor, compact mode, gray file icons, the island's size and other displays, the sidebar width slider (drag the edge instead), when long chats are compacted, the browser's home page and faster computer use. All of these now work in their standard way, also if you had changed them.
## Dec 25, 2026 · Set up a computer for your Heroes inside Tinihero
- Your Heroes can live on their own computer and keep working while yours is asleep. Open Heroes > Heroes computer, enter the address of a Linux computer you have, and Tinihero does the rest. No terminal and no Tailscale.
- Sign in to your subscriptions there on each maker's own page. Your logins are never copied. An API key goes there only when you tick it.
- If you already connected a computer over Tailscale, nothing changes. The iPhone app cannot reach a computer set up the new way yet.

## Dec 25, 2026 · Choosing a folder just chooses a folder
- Pick a folder and your new chat is in it. No form in between, and your text and files stay in the message box.
- It works the same from search, the shortcut and when you drop a folder on the window. Right-click a folder in the sidebar to change its name or icon.

## Dec 25, 2026 · A calmer usage window
- The usage window now says what you have left, not what you have used, with one thin line per limit and the time it resets right beside it.
- The limit that stops you first is on top and stands out. Only what is nearly out gets a colour.
- API keys have no limit to show, so they share one small line at the bottom.

## Dec 25, 2026 · The Heroes page waits for you
- Opening Heroes with no Hero yet no longer opens the New Hero window by itself. It opens when you click.

## Dec 25, 2026 · The message box is the only place for the model
- Settings no longer has a brain or a default model. The model you pick in the message box of a new chat is the one the next new chat starts on, also after you close the app.
- Effort in Settings > General now counts for every model, your own server and API keys too. You can still change it for one model in the message box. Chats you already have keep their effort.

## Dec 25, 2026 · The sidebar folds smoothly
- Hiding or showing the sidebar is now one calm movement: the list slides and fades while the chat glides into its place. Press again halfway and it turns around. With Reduce motion on it still changes at once.

## Dec 25, 2026 · New chats start on a model you connected
- If you are new, your chats start on what you really connected, like Kimi, DeepSeek or your own server. While nothing is connected, the message box says "Connect a model" and takes you there.
- If you already use Tinihero, your model stays as you set it.

## Dec 25, 2026 · Log in with your Kimi subscription
- You can log in with your Kimi membership, and Kimi, MiniMax and Qwen now show your subscription first and the API key second. DeepSeek has no subscription, and the app now says so.

## Dec 25, 2026 · Roblox mode is gone for now
- Tinihero no longer has its own Roblox mode. It will come back later as part of one mode for all games.
- Your old Roblox chats and projects still open, with every message and picture, and nothing on your computer was deleted.

## Dec 25, 2026 · Heroes wear a cape
- Your Heroes have a look of their own: a tiny figure in a big cape, with the Tinihero T at the collar. They look around, blink, think, hop when they finish and nod off when nothing happens. The cape follows every move a moment later.
- Every Hero keeps its colour and its shape. The shapes got new names.
- The ball in a Live call is new too: blue water that rises and rolls with a voice.

## Dec 25, 2026 · Tinihero is the name everywhere
- On a Mac, the two helpers that click for you and listen to you are now called Tinihero Computer and Tinihero Dictation. macOS sees a new name as a new app, so it needs your OK once more: Accessibility and Screen Recording for the first, the microphone for the second. Tinihero shows you where when you next use them.
- If System Settings still lists Helm Computer or Helm Dictation, you can remove them there.
- Activity Monitor and Force Quit now say Tinihero.
- On Windows, Tinihero's helpers have their name in Task Manager, your scheduled tasks are in a folder called Tinihero, and a new install goes into a folder called Tinihero. If you already have the app, it stays in the folder it is in.
- Your chats, settings and files stay where they are.

## Dec 25, 2026 · Two modes: Ask for approval and Bypass permissions
- Bypass permissions (it was called Full access) now never stops to ask. Sending, posting, buying, signing in with a saved login, changing settings and deleting all just happen, in typed chats and in Live. So only ask for what you really want done.
- Ask for approval (it was called Ask me first) asks before file changes, commands and risky steps, like sending a message or deleting. It no longer asks "may I use this app" for every app.
- Your chats keep the mode they had. The switch "Also ask before sending, posting or buying" is gone, because the two modes replace it.
- Tinihero still never types a card number, and the AI never sees your passwords. Heroes keep asking you the way they did.

## Dec 25, 2026 · The Dock says Tinihero too
- On a Mac where the app was installed as Helm, the Dock and the Applications folder still said Helm. The app now changes its own file name to Tinihero, once, the first time it opens after this update. It closes and opens again by itself, about a second later.
- Your chats, settings and schedules stay as they are.
- If there is already another Tinihero in that folder, or the folder cannot be changed, nothing happens and the app works as before.

## Dec 24, 2026 · Dots are now called Heroes
- The helpers that work on their own are now Heroes: a Hero, your Heroes. Everything they know, their chats, their schedules and their look are exactly as you left them. Typing "dots" in Search still finds them.

## Dec 24, 2026 · One field for every key
- You no longer choose between International and Mainland China when you connect Kimi, MiniMax or Qwen. Paste the key and Tinihero finds out by itself where it belongs.
- GLM keys from mainland China now work too.
- Your key only ever goes to the maker you picked. If the maker cannot be reached, Tinihero says so and you can try again.

## Dec 24, 2026 · The effort you set is the effort you get
- Type /effort high and press Enter: it now sticks on your own server too. Before, the app answered "Choose an effort level" and left it at Off.
- The message box now says "API key · Effort High". Before, "API key Off" looked as if your key was switched off.
- Every level you can pick now really changes what is sent to the model. Levels that did nothing are gone, and a model with nothing to pick says so.
- A model on your own server that Tinihero does not know now has Off, Low, Medium and High. If the server does not accept a level, one line says so and the chat goes on without it.
- Ask the AI which effort it is on and it knows. If you changed your instructions long ago, their old first lines no longer tell it that it is Helm.

## Dec 24, 2026 · Every click lights up smoothly
- When you click Automations, a chat, a tab or a settings page, it now goes softly from its hover into its chosen look. Before, it went dark for as long as you held the button and then jumped.
- Only one place is lit at a time. When you open Search, Automations or the open chat is no longer lit beside it, and it comes back when you close Search.
- A chat stays lit the whole time its three-dots menu is open, however fast or slow you click.
- After a click, nothing stays marked on a row your pointer has left.

## Dec 24, 2026 · Use your Kimi, MiniMax or Qwen plan
- If you pay Kimi, MiniMax or Qwen every month, you can now use that plan in your chats. Click one of their models in the model menu, or open Settings > Subscriptions, and paste the key from your plan.
- There is one field for both. Paste a plan key or an API key and Tinihero asks the maker which one it is, for free. Accounts from mainland China work too.
- You can connect several plans at once, and keep a plan and an API key of the same maker side by side. The menu and the message box say Subscription or API key, and Tinihero never switches between them by itself.
- When a plan runs out, you see the maker's own message. If you also have an API key there, one click sends your message again with it.
- These plans are for chats only, because the makers don't allow them for automatic work. Heroes can use the maker's API key instead.
- GLM still needs an API key: its monthly plan only works in the tools Z.ai lists. DeepSeek has no monthly plan.

## Dec 24, 2026 · A chat never fills up with file cards
- When the AI makes a lot of files, like hundreds of logos for a website, the chat shows one card for all of them: "300 SVG files in public/logos". Open shows the folder. Before, every single file got its own card.
- One answer shows 4 file cards at most: the page and documents first. The others are behind a small row, "and 9 more files". Click it to see and open them.
- When you ask for a website, its page now gets a card too. Small pictures that only belong to the site do not.
- It works with every model, in Heroes, in the task monitor, and in the chats you already have. Every file is still in the Changes panel.

## Dec 24, 2026 · One hover in the whole app
- Almost everything you can click now reacts to the pointer the way a chat in the side panel does: the same soft fill, growing in at the same speed. That covers the model menu, the message box, every menu, the strip at the far left, Settings, Heroes, Needs you, Extensions, Sites, and the browser and terminal panels.
- It works the same in light and dark mode. Nothing moves or changes colour until the pointer is on it.
- Filled buttons, delete buttons, switches, text links and the edges you drag keep their own reaction.

## Dec 24, 2026 · Connect a model right in the model menu
- The model menu now always starts with DeepSeek, Kimi, MiniMax, GLM and Qwen, then Claude and ChatGPT, also when you have not connected them yet. Those say Connect.
- Click one and it connects right there. Paste your key, or sign in with your Claude or ChatGPT plan. The model you clicked is then picked for you.
- If your computer already has a key for that maker, Tinihero finds it and shows where. It is only used after you click Use it.
- Get a key opens the maker's own key page.
- Claude and OpenAI models on an API key are now under Default, next to the ones on a plan.

## Dec 24, 2026 · One hover in Needs you, and no switch on the Heroes screen
- In Needs you the whole row now lights up under the pointer, the way your bots do in the Heroes list. Before, only a box around the words did.
- Mark done still has its own hover, and the row stays lit while you are on it. A click anywhere else on the row opens the chat.
- The small Code / Heroes switch at the top of the Heroes screen is gone. Home and Heroes are both on the strip at the far left.

## Dec 24, 2026 · Light mode is readable again
- In light mode the row under the pointer turned black in the sidebar, and the scroll bar was dark. Both are light now.
- Faint words, folder icons, Hero names, badges and dividers in light mode are easier to see, in every colour theme.
- Dark mode looks exactly the same as before.

## Dec 24, 2026 · A steady cursor in the empty box, and one hover in the Bot Marketplace
- In an empty message box the cursor stays in front of the grey hint. Before, a space you could not see let it step into the first letter.
- Letting go of Option before Space after talking no longer types blanks.
- The cards, chips and buttons in the Bot Marketplace now react to the pointer the way your bots do in the Heroes list.

## Dec 24, 2026 · Heroes run on the model you pick
- Every Hero has its own model now: DeepSeek, Kimi, Claude, ChatGPT or any other you have in Tinihero. Pick it when you make the Hero, or later in its panel under Its AI.
- The list is the same one your chats use. Your chats keep their own model.
- A Hero uses your API key only after you picked that model for that Hero. Tinihero says so before you create it.
- Heroes you already have stay on the model they run on. A new Hero starts on the model you use for chats.
- If a Hero's model is gone, for example because you removed the key, its chat says so and has a button to choose another one.
- While your Heroes run on the Heroes computer, models on your own API keys are not offered for them yet.

## Dec 24, 2026 · Heroes answer again when their saved conversation is gone
- A Hero or a Claude chat you had not used for a while could stop with "No conversation found". Now it starts a new conversation by itself, hears your recent messages again, and answers.
- A quiet line in the chat says that older messages were reloaded.

## Dec 24, 2026 · Heroes have their own icon
- The Heroes icon on the left is now a Hero's face: a round head with two eyes. It is the same one in the menus and in Settings.

## Dec 24, 2026 · Tinihero has its own logo
- The old H is gone. The new logo is a filled circle cut by a T, and the T's bar waves like a cape.
- You see it on the app's icon on Mac and Windows, inside the app, and on Tinihero for Chrome. On a Mac the icon still follows light and dark.

## Dec 23, 2026 · Helm is now called Tinihero
- The app has a new name: Tinihero. It is the same app, and your chats, settings, logins and folders stay where they are.
- On a Mac that updates by itself, the file in Applications may still be called Helm. Open it as before.
- On Windows the Start menu and desktop shortcuts now say Tinihero.
- Some names stay: the ~/Helm folder, and the two helper apps macOS lists as Helm Computer and Helm Dictation, so you don't have to give any permission again.
- The Codex theme is now called Tinihero too. It looks the same.

## Dec 23, 2026 · Saved logins and My details on Windows
- Settings now has Logins on Windows too. Open a sign-in page, ask Tinihero to sign you in, click Sign in on the card, and Tinihero fills your saved login. The AI never sees the password.
- My details is there too, but Tinihero can't fill forms with them on Windows yet: that needs Live, which is only on the Mac.
- Passwords are locked by your PC's security chip (TPM) and your Windows account. On a PC without that chip Tinihero saves no passwords and says so.

## Dec 23, 2026 · A buddy on your home page
- Tinihero now comes with its own little buddy. You see it on the home page and when Needs you is empty, in a pose that fits the moment.
- Your own buddy still comes first. Choose a picture in Settings > Appearance > Buddy picture, and remove it any time to get Tinihero's buddy back.

## Dec 23, 2026 · Tinihero's cursor, notes and floating dock come to Windows
- While Tinihero uses your apps you see its own cursor and the soft glow around the screen, as on the Mac. They never take your clicks or keys, and the AI's pictures leave them out.
- Tinihero can point things out on your screen: a short note, an arrow or a box on another app's window. They move with that window. Press Esc twice to clear them.
- With the "Outline" look (Settings > Appearance), the dock floats beside Tinihero's window when there is room for it.
- A double click in Edge, Chrome and apps built like them now chooses the word, and Tinihero can type on an empty line there.
- In apps without readable text, Tinihero can tell whether its click did anything.

## Dec 23, 2026 · Connectors work on Windows
- Connectors you sign in to now reach Claude on Windows. The small helper that hands over the sign-in only worked in a Mac's shell.
- Connectors that start with a short name, like npx, now start on Windows when Tinihero checks them and when a Hero uses them.
- Nothing sits under Windows' own minimise, maximise and close buttons any more: Add skill, Refresh and Search on Extensions, and in the older looks also Create on Automations and Knowledge and Share in a Hero's chat.

## Dec 23, 2026 · API keys say what is really wrong, and your own server gets your pictures
- When a provider turns a message down, Tinihero says why: today's free limit is used up (and when it is back, if the provider says so), the model can't use tools, there is no such model, the key was refused, no credit is left, or too many requests. Before, several of these looked the same.
- "Can see images" for your own server now also works in a chat that is already open. Switched off, no picture is sent any more, and Tinihero tells you when one was left out.

## Dec 23, 2026 · Computer use on Windows learns what the Mac could do
- Use the mouse or keyboard in the app Tinihero is working in, and Tinihero stops at once.
- Tinihero no longer types over text that is already there, unless the words to replace are named.
- It can drag things and draw, also in one go right after opening a page.
- "Find" looks through a whole window, also what is scrolled away, and opens the right page of Windows Settings.
- Long lines are read whole. A picture of the whole screen shows the screen you are working on, not always the main one.

## Dec 23, 2026 · The mouse works in terminal programs on Windows
- Programs you click in, like file managers and editors, now get your clicks, the wheel and dragging in Tinihero's Terminal on Windows, as on the Mac.

## Dec 23, 2026 · A new chat gets its answer on a slow computer too
- Tinihero gave the AI's program 15 seconds to start and then ended it, even when it was only slow. On a busy Windows computer that stopped new chats with "stopped unexpectedly". Tinihero now waits up to 2 minutes, and Stop still works while it waits.
- Sending again right after such a stop could get no answer at all. Your message now always goes to a fresh program.

## Dec 23, 2026 · The dock is readable again in light mode
- In light mode the dock on the left had dark icons on a nearly black pill. It is a light pill again, on Mac and Windows.

## Dec 23, 2026 · Computer use on Windows makes fewer mistakes
- Tinihero never types into the wrong window any more. If another window has the keyboard, it stops and says so.
- "Replace these words" now really replaces them. Before, the new words were typed next to the old ones.
- Tinihero opens a web page and reads it in one step, as on the Mac.
- Apps from the Microsoft Store, like Calculator and Settings, are told apart. Tinihero asks for each one on its own.

## Dec 23, 2026 · The task monitor opens by itself on longer jobs
- When a job takes longer, the task monitor opens beside the chat with a short list: what is done, what the AI is on now and what comes next. Six rows at most. Its other parts wait folded under it.
- Close it with its X and it stays closed on that chat. The checklist button at the top still opens the full task monitor.
- It never opens over a panel you have open or in a narrow window. You can turn this off in Settings > Task monitor.

## Dec 23, 2026 · Quicker second message, and why an answer was slow
- In a chat without a folder, your next message now leaves right away. Before, Tinihero started the AI's program again for every message, which cost up to a second and a half.
- When an answer took long, the line under it now says why: "Thought for 14s" or "Waited 12s for the model to start". It only shows when that part took more than 5 seconds.

## Dec 23, 2026 · A long step says what it is really running
- A step that opened a folder and then ran a long script was called "Changed folder" the whole time. It is now named after the script, like "Ran check.mjs". The same goes for steps that started with a note, a short wait or a quick look.
- "Still running" names the command when Tinihero has no better title for it.

## Dec 23, 2026 · Search every OpenRouter model, and a short list of the best
- The model menu has a search field on top. Type a maker or a model, for example "glm" or "claude": it looks through your own models and everything OpenRouter has. Arrow keys and Enter work, and spaces and dashes don't matter.
- Before you type, OpenRouter shows a short list: the newest from DeepSeek, Kimi, GLM, MiniMax and Qwen, then OpenRouter's own two that choose a model for you. Tinihero works it out from OpenRouter's live list, so new models show up by themselves.
- The model you are using always stays in the list.
- OpenRouter's "batch" models are gone from Tinihero. They only take overnight jobs and could never answer in a chat.

## Dec 23, 2026 · Your own API comes first in the model menu
- The Custom tab of the model menu now starts with Your own API, then the makers you added a key for. OpenRouter's long list comes last.

## Dec 23, 2026 · The thinking level you pick for DeepSeek is now used
- DeepSeek on your own server entry (Your own API) now offers its real levels: Off, Low, High and Max. The one you pick is really sent. Before, Tinihero showed a level there and never sent it.
- It starts at Off, which is how it always ran. A level you saved before counts as Off, so nothing gets slower until you pick one yourself.
- Thinking costs time. In our test, opening YouTube took 1 to 2 seconds longer with a level on, and filling a small table took 10 seconds longer or more.
- If your server does not accept a level, Tinihero sends your message again without it and tells you in one line.

## Dec 23, 2026 · Add an API key from the model menu
- The model menu has an "Add API key" row at the bottom. Click it, then paste: the box is ready for your key.
- After a key connects, Tinihero says where its models are.
- Google's Lyria models are gone from the chat models. They were marked Free, but they make songs and OpenRouter bills each one.

## Dec 23, 2026 · Everyday jobs in your Mac's apps need fewer steps
- With DeepSeek, a small table in Numbers now takes about 12 seconds instead of 30 in our test, and it landed in the right cells every time (before: 3 of 5 times). Copying a line from a page into a note takes about 5 seconds instead of 10.
- "Write this in Notes, that in TextEdit, then go back" can now happen in one go.
- Long lines on a page or in a note reach the AI whole. It used to see only the start and then took pictures to read the rest.
- "Open another tab and draw something" opens the page and draws in one step. It takes about 12 seconds as before, but the very slow runs are gone: the slowest of 15 took 18 seconds, before it could be 40. The new tab opens a few seconds later than it used to, because the AI plans the picture first.

## Dec 23, 2026 · Your profile picture says Edit
- Point at your picture in Settings > Profile and it turns grey with the word Edit on it. The faint square behind it is gone.

## Dec 23, 2026 · Quicker first move in your Mac's apps
- With DeepSeek on your own server, the first step now starts about two thirds of a second sooner after you press Enter. Tinihero gets the chat ready while you type, also when you use connectors. Before, it quietly skipped that.
- The AI no longer goes looking for the computer tool when it already has it.
- While it prepares a step, the chat says "Writing a computer step" instead of a technical name.

## Dec 22, 2026 · A bigger picture on your profile
- Your character or photo in Settings > Profile is about twice as big.
- The orange star is gone from the big character when you pick your picture.

## Dec 22, 2026 · Faster jobs in your Mac's apps
- "Open YouTube", then "open another tab and draw something" no longer goes quiet in the middle. In our test with DeepSeek the drawing took about 13 seconds instead of 57, and the longest pause went from 21 seconds to 7.
- Tinihero looks at the window and goes on as soon as a page is there, instead of waiting a fixed few seconds.
- "Chrome" now means Google Chrome, so the AI no longer has to ask twice.

## Dec 22, 2026 · Connectors you can see
- Extensions > Connectors now opens on what you can add: Notion, Linear, GitHub and more, as tiles like on Discover. Your own connectors are right under them, with the same switches, Check and menus, and the whole list follows. No Browse click any more.
- Discover has a Connectors section of its own, next to the skills and never mixed with them. "See all connectors" takes you to the full page.
- One you already have, in Tinihero or in Claude Code, shows a check instead of a plus.

## Dec 22, 2026 · Your character on your profile
- Settings > Profile now shows the character you picked instead of a grey square with your first letter, and it changes as soon as you press Save. The button at the bottom of the left rail shows it too. A photo you uploaded still comes first.

## Dec 22, 2026 · Model icons in color
- The icon next to a model now has its maker's real color: the orange Claude star, the blue DeepSeek whale, Gemini's four-color star. You see it in the message box, the model menu, Settings and everywhere else a model is named.
- ChatGPT, Grok, GitHub and Anthropic's letters stay black or white, because that is how their makers draw them. The Outline look keeps every icon in one color.

## Dec 22, 2026 · Dictation stays out of your way
- While you talk, the message box stays as it is. Only the mic changes: it turns into a few small bars that follow your voice. Click it or press Enter to finish. The tiny x or Escape cancels.
- The other buttons keep working while you talk. Send finishes the dictation first, then sends all of it.
- Words now fade in one after another like a wave, in the message box and in replies. They no longer move up as they appear.

## Dec 22, 2026 · A bigger home card and a greeting
- The card on the home page, with your buddy, its number and the postmark, is half as big again. In a short window it gets smaller so the message box keeps its place.
- The line under it greets you by the hour: "Hello, night owl" late at night, "Good morning" in the morning, and a line of its own on Friday evening and at the weekend.

## Dec 22, 2026 · Pick a folder faster
- The folder button under the message box opens a new picker. Start typing to find a folder by its name or its path, move with the arrow keys, and press Enter to pick it. Escape closes it.
- "No folder" comes first, your current folder has a check, and a long list scrolls inside the picker. Hold the pointer on a folder to see its full path.
- Inside a chat the same panel shows the folder in Finder or starts a new task in another folder.

## Dec 22, 2026 · DeepSeek gets on with it
- The AI can now pick from a drop-down and set a date on a web page in one step, in Tinihero's own browser and in your Chrome. Filling in a form with DeepSeek went from about two minutes to under 20 seconds in our test.
- Tinihero no longer stops to ask when the AI writes several plain files in one go. It still asks before anything that deletes outside the task, and before shell scripts.
- A new DeepSeek chat starts to answer a little sooner.
- A new DeepSeek key starts on V4.1 Flash, the smartest and cheapest one. V4 Pro is still in the list.

## Dec 22, 2026 · DeepSeek, Kimi, MiniMax, GLM and Qwen come first
- Paste a key from MiniMax, GLM (Z.ai) or Qwen (Alibaba), as you already could for DeepSeek and Kimi, and chat with their newest models. The key goes only to its maker, and only a model you pick is billed.
- These five now stand first in the model picker, in Settings > Subscriptions and in the setup of a new install. Claude and ChatGPT come right after them and keep everything they had. The model you use today stays as it is.
- Each model on a key shows the thinking levels it really has, Max included where it has one.
- Models that can see pictures, like DeepSeek V4.1 Flash and Kimi, now get real screenshots when they use your Mac.
- Models on your API key can search your past chats too.

## Dec 22, 2026 · Steps you can follow
- The steps of a longer job now stand on one line in the Task monitor: a ring for each step, a check that is drawn when it is done, and a dot, "Working" and a clock on the one it is doing now. The line fills in your theme's color down to that step.
- A failed step gets a red ring with a cross and stays in the list. Click a step to see its exact command and result.
- The plan you approve shows its steps the same way, numbered.

## Dec 22, 2026 · See your sites
- The Sites page shows a picture of every site's own first page, with its name, when you last changed it and whether it is running. Click the picture to open the site beside the list.
- Switch between cards and a list. Tinihero remembers which one you like.
- A site that needs its own server gets its picture the first time you start it. Until then it has a quiet tile with its icon and name.

## Dec 22, 2026 · Tinihero remembers what you tell it
- The new Memory page holds short notes about you. New chats start with them, on Claude, ChatGPT and your API-key models, so you do not have to repeat yourself.
- Nothing is saved without your click. Type "remember that ..." or press Remember under a message, or let the AI suggest a note: a card shows it with Save, Edit and No.
- A small Memory chip shows which notes a chat got. Switch memory off for one chat there, or for every chat in Settings > Instructions.
- Notes are plain Markdown files that also open in Obsidian. Change or delete them in Tinihero or in the folder. You can choose another folder in Settings.
- Tinihero refuses to save passwords, keys, codes and card numbers. Saving a note uses no AI.

## Dec 22, 2026 · Replies that hold still
- While a reply is written, the words you already see stay where they are. Each word still fades in, once. Lists, bold text, code and tables no longer jump or show up a second time.
- A table keeps its column widths from the start and adds one whole row at a time.
- When a reply ends, nothing above moves: the notes stay, and "Worked for" shows under the reply. Next time you open the chat it is folded up as before.

## Dec 22, 2026 · A card on the home page
- The home page starts with a small card: your buddy in a pose that fits the moment, one true number that changes each day (your chats this year, your chats this week, or days in a row with a chat), and a Tinihero postmark. With no buddy it shows Tinihero's mark.
- The big H is gone from the home page, and the year of chats moved to Settings > Profile > Activity.

## Dec 22, 2026 · My usage at a glance
- My usage now groups your limits by provider, each under its own logo: Claude, Codex and Google AI, always in the same order.
- How much you have used comes first and large, and the reset times line up on the right. A limit turns amber from 75% and red from 90%.
- With two accounts of one provider, each account's limits stand under its email.

## Dec 22, 2026 · Buddy picture
- Choose a picture in Settings > Appearance to see it when Needs you is empty. It stays on this device. Remove it any time to get the original look back.
- A buddy can also be a pack of drawings: a different one per page, in your theme's colours, that breathes and blinks a little. It stands still with Reduce motion on.

## Dec 22, 2026 · Your task list stays put
- Opening Automations, Needs you, Sites, Together, Knowledge, Repo Wiki, Archived or What's new no longer hides your task list or changes its width. The page opens beside it, and only your own sidebar button opens or closes the list. Extensions still shows its own categories there, at the same width.
- What you opened is lit, and clicking a task takes you straight back to it. Back and Forward leave the list the way you have it.
- Automations has a new page: cards with a switch, the schedule and the next run, a filter for active and paused ones, and an order you choose.
- Every page now fits the space beside the list, also in a small window with a wide list.

## Dec 22, 2026 · One theme menu
- Choose Codex, Mono, Ember or Liquid Glass in Appearance. Your choice now colors the buttons, messages and sidebar too. If your old theme is gone, Tinihero switches to Codex and keeps your other settings.
- The cloud beside the laptop is for upcoming cloud sessions. Heroes still has its own button.

## Dec 22, 2026 · Drag your tasks into your own order
- Drag a chat in Recent tasks up or down and drop it where you want it. A green line shows where it will land, and the order stays after a restart. New chats still appear on top.
- Rows light up and fade out more softly as the pointer moves over the list, and the pointer is a hand over anything you can click there.
- New Task and Search show their shortcut while the pointer is on them. The icons on the left strip name themselves at once, with their shortcut.
- The left strip joins and parts smoothly: both pieces stay round until they touch.

## Dec 22, 2026 · Models by provider, calmer corners
- The model picker lists your models under their provider again: Anthropic, ChatGPT, and your own keys.
- Your message bubbles have tighter, flatter corners and no outline. Buttons, cards and windows share the same corner shape.

## Dec 22, 2026 · A window that sizes and zooms right
- Tinihero opens at 1320 by 800 in the middle of your screen, once. After that it remembers the size and place you leave it at. It can get as small as 720 by 540.
- Drag the edge between the task list and the chat to make the list wider or narrower. Drag it far in to fold it away. A double click puts it back.
- ⌘ + and ⌘ − make everything bigger or smaller, ⌘ 0 puts it back. They are in the View menu too.
- In a wide window the model button shows how hard the model thinks. The "Wide" chat width is 968 points.

## Dec 21, 2026 · A new rail, task list and chat
- The rail on the left is one rounded strip. Click the thin line in it and your account drops to the bottom. Click again and it comes back up.
- Task rows are squarer and light up softly under the pointer. Rest on one and a small card shows its full name and its age.
- The top bar, the chat and the message box have new sizes, spacing and icons.
- Escape on an open skill sheet closes the sheet and keeps you on Extensions.

## Dec 21, 2026 · Pages that open and move together
- Drag the message box by its top edge to make it taller. It stays that way.
- On "Needs you", Extensions and Settings the task list steps aside and only the rail floats. Its green circle glides to where you are.
- Extensions has its own list on the left and shows quiet placeholders while the market loads.
- Settings opens on your profile: your picture, your line about yourself, your token numbers and your plan. "Activity" opens the year grid.

## Dec 21, 2026 · Green by default, and themes to pick
- Tinihero now opens in a soft green-tinted dark, with a green send button and green highlights.
- Settings > Appearance > Theme has Green, Blue, Purple, Rose, Amber and two gradients. A switch is instant.
- Light mode gets the same theme colours.
- The Extensions header stays on one line, and search is a magnifier until you click it.

## Dec 19, 2026 · Screenshots you can put anywhere, by voice
- On a Live call, say "screenshot the weather and put it into my email to Jessica". Tinihero cuts out that card, opens Mail and pastes it as a draft. Sending always asks you first.
- "Pin the forecast over Keynote, bottom left, half see-through" lays the picture over that app. It moves and hides with the app, and your clicks go through it.
- Each one gets a short name for the rest of the call, so "make it smaller", "the weather one" and "the last two" work later.
- "Copy it" and "save it to the desktop" work too. Nothing becomes a file unless you ask.
- With a password or a saved card in view, Tinihero takes no picture and says why. Tinihero keeps each capture until you choose where it goes.

## Dec 19, 2026 · Tinihero never types over your text by mistake
- Ask Tinihero to fill in the empty answers of a form or a document. When the page moves while it works, Tinihero finds each box again. It used to type over the headings.
- Before the first letter Tinihero reads what is selected or already written there. If it was not asked to replace that, it stops and says what is there.
- After typing Tinihero reads it back. A word your app "corrected" is put right, or Tinihero tells you.

## Dec 19, 2026 · Live waits for the page
- "Go into Files on this page and open the newest one": Live now waits until the new list is really there, and goes on the moment it is. A page that is ready at once is as quick as before.
- "Newest", "first", "last" and "the second one" mean a place in the list you see.
- If a click doesn't work out and your chat's model takes over, it starts from the window as it is now and knows what was already done.

## Dec 19, 2026 · Live knows what you are looking at
- During a call Live reads the window in front as text, so "this", "here" and "that page" mean what is on your screen.
- Ask about an article or a mail on your screen. Live now reads whole paragraphs, not only their first words.
- "Change my profile" with your class site open starts there. Live no longer asks which app or site when one is right in front of you. The same goes for a request you type.
- "Open the link" with three links on the page? Live asks which one. With only one, it opens it.
- "Show my other calendar": Live opens the place where you pick one and looks there before it asks you.
- You do not need the exact name. "Open the one about the heating" opens the mail "Boiler service on Monday" if only that one fits. With two that fit, Live asks.
- The text stays on your Mac until you ask for something, and then goes only to your private model. Windows with a password or your saved details are never read.

## Dec 19, 2026 · Live finishes all the steps you ask for
- On a Live call, "go to Discord and mute the gaming server" does both. Live could stop after opening the app, without a word.

## Dec 19, 2026 · Ask Live to tell you when it's done
- Start a command, a download or an export, then say "tell me when it's done". Live watches that window and says how it ended at the next pause. You can name a window too, such as "the second terminal". After Live puts up several windows it uses the same numbers.
- Ask what it is watching, or tell it to drop one. It stops after 20 minutes or when the window closes, and says so.
- Reading a terminal needs Screen Recording access. The picture is read on your Mac and deleted right away. The last lines go to the same private AI server Live already uses, which writes the sentence.

## Dec 19, 2026 · Eyes for what has no name
- On a Live call Tinihero can open a picture, a shape or an icon that has no text: "open the latest picture I sent".
- The looking happens on your own PC. Pictures of your windows go nowhere else and are never saved. No picture is taken of a window with a password, a card number or a private browser window.
- A small button without a name is marked first, and Tinihero asks before it presses it.
- Off until a PC is set up for it.

## Dec 19, 2026 · Find anything in a window
- Say or type "find the setting for voice typing" or "where is the part about refunds". Tinihero reads the whole window at once, also what is scrolled away, jumps to the right place and puts a box around it.
- It understands other words for the same thing: "voice typing" finds "Dictate anywhere".
- Finding something never changes it.
- "Go to the team page" or "I want to see my payments" opens it. "Where is it" shows you the place.
- "Find something for someone who loves the sea" gets an answer, not only a box.
- Not in the open window? Tinihero looks through the other sections of that app, its settings and its menus. It remembers where things are, so the second time is quicker. If it is not there, Tinihero says so and goes back to where you were.

## Dec 19, 2026 · Drawing on paint websites
- Ask Tinihero to draw on a paint website and it draws on the white paper. On some sites it used to land on the colour picker.
- Tinihero looks at the picture after the first line. No line there? It tries once more with your real pointer, and if that fails too it says so. It no longer says "done" over an empty page.
- A whole drawing goes down in one go, in a few seconds, with its corners intact.

## Dec 19, 2026 · Change one drawing, keep the other
- Have two things on your screen? Say "remove the top right one", "make it big and in the middle" or "move the note to the left". Tinihero changes that one and leaves the rest. It used to add a second one, or clear everything.
- What Tinihero says afterwards is read from what is really still up.
- "Draw a soccer ball" with no app or site named goes on your own screen. No browser tab opens for it.

## Dec 19, 2026 · Live waits for the end of your sentence
- On a Live call, stop in the middle of a sentence and nothing happens with the half. It used to go to the model you picked as a task. Say the rest and Live takes both parts as one request.
- "Open Notes or ... Mail" no longer opens Notes while you are still choosing.

## Dec 19, 2026 · Live talks less and knows when it is done
- On a Live call, Tinihero no longer tells you what you can already see. Opening an app, a page, a tab, a search or a set of windows happens without a sentence, unless it takes longer than a second.
- When Live passes work on to the model you picked, it says so once per call. After that you only hear the result, in a sentence or two. The details are in the chat.
- Answers, questions and anything that went wrong are still said out loud.
- On a Live call, when you only ask to open, search or write something and it worked, Live leaves it at that. It sometimes said "Let me get that worked out" and passed the finished job on because the new page still looked empty.

## Dec 19, 2026 · Say "sign in" and you are signed in
- On a sign-in page, say or type "sign in", "yeah, sign in" or "log me in". Tinihero fills your saved login and sends it, also when the page asks for the email first and the password after. Works on a Live call, in the message box, and when the AI you picked reaches a sign-in page.
- Two accounts for one site? Name one, like "sign in with my school account". If you don't, Tinihero asks one short question.
- Nothing saved for that site yet? Tinihero opens its own small box. Type the login once, press Save and sign in, and it knows it from then on.
- If the site wants a code, Tinihero says so once and notices by itself when you are in.
- A password is only filled on the exact site it was saved for, never on a look-alike address or inside another site's page. The AI never sees it, and when the AI wants to sign in without you asking, Tinihero asks you first. Card numbers and codes stay yours to type.
- Saved logins are now locked by your Mac's security chip, so an update of Tinihero doesn't make macOS ask for your keychain password. Logins you saved before are moved over the first time they are used.

## Dec 19, 2026 · Passwords stay out of Live calls
- Type or say a password, PIN or sign-in code on a Live call and it goes no further: no AI gets it, Live never says it, and the chat shows [Private input] instead. This is decided on your Mac before anything is sent.
- Live signs you in with your saved login instead, and says once that it keeps passwords out of the chat.
- Say "that's my password" after a word you typed, and that word disappears from the chat too.

## Dec 19, 2026 · Searches stay on the site you are on
- On a Live call with a shop or any other site open, say "search here for a scarf" or "find something for a 10 year old on there". Tinihero uses that site's own search and no longer googles the site's name.
- Tinihero no longer says "no text appeared" when a new search address did arrive in the browser.
- If text really does not land in a one-line field, Tinihero tries that field once more before it says so.

## Dec 19, 2026 · Live no longer makes up prices
- On a Live call, ask to swap part of a plan and redo the costs and the model you picked works out the new part. Live used to make up a price sometimes. Sums with prices it already has are still answered right away.

## Dec 19, 2026 · Ask to see it, and it is on your screen
- Ask to have something shown, written, put up, drawn or explained on your screen and it goes up as a card: a sum with its working, a list, steps, a comparison or a short note. Works the same on a Live call and in the message box, about a second after you ask.
- "Put that on my screen" means the last answer. If you ask first and say the words a moment later, Tinihero puts those up.
- The card carries the question as its title, so a sum reads at a glance. Asking for the same thing again updates its card.
- Pictures, charts and diagrams go to the model you picked in the chat.
- On a Live call, "write that..." no longer opens a new note while you are still saying where it goes, and a long pause before the words is fine.

## Dec 19, 2026 · Follow-ups change the subject
- Ask for one thing on your Mac, then type "now the other one", "actually make it Friday" or "and Madrid". Tinihero does the same task for the new thing and no longer repeats the old one.
- In a Live call, open Maps, Music or the App Store and then ask it to find something. Tinihero searches in that app and no longer goes to Chrome.
- "New note that says buy milk" writes the note. Tinihero used to read it as a purchase.

## Dec 19, 2026 · Live finishes what you ask for
- On a Live call, quick things still happen right away. Anything that needs reading, comparing, choosing or research goes to the model you picked in the chat, in the same turn. So does anything Live gets stuck on. Live says so in one line, then tells you what came of it. The full answer is in the chat.
- Live knows what the chat already found out, whether you typed it or said it, and no longer asks for things the chat already answers.
- "Search this shop for a drum" now uses the shop's own search box, not Google.
- "Scroll down a bit" works.
- Live no longer ends on "I can't read that from here" or asks you to paste a page. It passes the request on and comes back with the answer.
- A question about work that is still running goes to that work. "How's that going?" gets a short status.
- "Open their website" when nobody was named gets a question first. Nothing opens until you answer.
- If the fast model is down, Live says one short line and the model you picked takes over.

## Dec 19, 2026 · Live lets you finish
- If you go on talking before Live's answer starts, your words become one request and get one answer.
- A lone "so" or "um" gets no answer. Live waits for the rest.
- "Write on my screen", a pause, then the text: Live treats it as one request, also when it already asked what to write.
- The chat only shows what Live really said out loud.

## Dec 19, 2026 · Fewer pauses in long jobs on your Mac
- The model you picked decides, and a fast model does each run of clicks and typing in one go. It then gets the window's text back, so it can judge right away instead of looking again.
- When the fast model cannot finish, it says what it already did, so nothing is done twice.
- Tinihero waits for a web page to answer before its next click. A slow checkbox is no longer switched back.
- Claude chats can search the web right away, without looking up the search tool first.

## Dec 19, 2026 · Fewer screenshots
- Tinihero reads a window's text and no longer takes a screenshot beside every click. Short text pages need none. Maps, charts, photos and games still get one when the next step depends on seeing them, and so do terminals, documents and long messages when their text does not fit.
- A step that fails no longer comes with a screenshot.
- A click aimed at a screenshot goes through the first time, in the window you are working in.

## Dec 19, 2026 · Screenshots stay out of the chat
- Pictures Tinihero takes while it works no longer fill the chat. Open "Worked for" and click the step that says "Took a screenshot" to see one. The arrows show the rest. Older chats read the same way.

## Dec 19, 2026 · Web pages open faster
- When Tinihero opens a page in your browser, it carries on as soon as the page is there and reads it in the same step. It used to wait a fixed 4 to 9 seconds.
- If a button has moved or gone, Tinihero gets the window as it is now and can click the right one next.
- If you don't name an app while Tinihero is in front, Tinihero works in the app behind it.

## Dec 18, 2026 · The model you picked does the thinking
- Ask for something on your Mac and a fast model still opens apps, clicks and types right away. When the job needs reading, comparing or a decision, the model you picked in the chat now takes over in the same turn. It gets your exact words and links, the chat so far, what is already done and the text of the window in front.
- The same happens when the fast model gets stuck. It no longer ends the turn with "I couldn't work out the next step."
- Typed requests no longer send window pictures to a paid OpenRouter model. The model you picked looks at the window itself.

## Dec 18, 2026 · Many windows from one request
- Say or type one sentence for several windows, each with its own job: "four terminals, run the site in the first and the tests in the second". Works for terminals, sites, Finder folders and text documents, in a grid unless you name another layout.
- Tinihero uses the terminal app you use most, not always Apple's. Your own open windows stay as they are.
- Follow up by position: run something in the second one, close the third, swap the left two, make the first one bigger.
- Commands that delete, overwrite, force or use sudo ask first. The other windows start without waiting for your answer.

## Dec 18, 2026 · Live tells you what it found
- When work you handed over in a call finishes, Live says what came out of it at the next pause. If it failed, Live says why. The full answer stays in the chat.
- Ask "how's it going?" or "what did you find?" at any time. Say which job to cancel and the others carry on.
- Hanging up, or a short connection drop, no longer stops work you handed over. After you hang up the answer waits in the chat.

## Dec 17, 2026 · Live can see the window
- On Mac, Live can follow changes in a game, video or canvas even when the app has little text. With Screen Recording access and a saved OpenRouter key, Live sends the current window to Gemini Flash Lite for visual steps. Tinihero keeps these frames in memory.

## Dec 17, 2026 · Mac permissions
- Tinihero checks screen access when it starts. If a switch is off, one message in the chat names Helm Computer and opens the right pane in System Settings. You can dismiss it.

## Dec 16, 2026 · Subagents in Claude and ChatGPT
- Claude and ChatGPT can use their own subagents. Each one gets a step in the chat. Open the step to read its answer.
- Subagents work in the same folder as the chat. Their edits show up in Changes. Ask me first, Stop and Esc also work for subagents.
- DeepSeek and other models that use Tinihero Helpers keep their helper chats and Apply cards. You can still open old helper chats.

## Dec 12, 2026 · Heroes remember like Grok Bot
- Tell any of your Heroes your name, time zone, language or city once, and all your Heroes know it. Everything else a Hero learns stays with that Hero.
- Say "remember that…", "that's wrong, it's…", "forget…" or "what do you remember about me?" in plain chat. A quiet "Saved to memory" line shows each change; Show opens it in the memory panel, where you can fix or delete it.
- Heroes bring the right memories to each message instead of a short summary, and look prices, balances and schedules up again instead of trusting an old note.
- In a group chat a Hero uses what you told it, but keeps private things out of the group unless you ask there.
- Memory never keeps passwords, codes, cards, street addresses or phone numbers; the Hero tells you where they belong.

## Dec 12, 2026 · Hero setup

A new Hero keeps its question right above the message box. Pick an answer or type your own. DeepSeek can ask directly and gets one reminder if it stops halfway through setup.

## Dec 9, 2026 · Hero chats: steadier and cleaner
- Answering a bot's question card no longer leaves the chat on empty space: your answer and the bot's reply land where a sent message does.
- A bot fresh from the Bot Marketplace keeps its hello above its first question, without an extra "I sent you a question card" line.
- The working line under a bot's message no longer flashes on quick steps like a web search: each line stays for a moment and the words fade over.
- Hero chats no longer show Code's "No save point" note.

## Dec 9, 2026 · No more "not installed" while Claude updates itself
- When Claude Code, ChatGPT's Codex, Copilot or Google's program is in the middle of updating itself, a message you send waits a few seconds and starts as soon as the program is back, instead of saying it is not installed.
- If the program really is missing, you still get the same message, after about 15 seconds. Stop ends the wait.

## Dec 9, 2026 · Bot Marketplace for Heroes
- Twelve ready-made bots from Tinihero: Lead Finder, Outreach Writer, Inbox Manager, Researcher, Website Checker, Social Poster, Meeting Prep, Deal Tracker, Bookkeeper, Daily Briefing, Price Watcher and Personal Assistant. Open it from the grid button in the Heroes sidebar.
- Tap Add and the bot joins your sidebar, opens its chat and asks its first getting-started question. It brings its own job and playbook, and nothing is sent, bought or posted without your yes.
- The page grows with your window, so it fills a big screen.
- A bot you already have shows Open instead of Add. Your bots can add one for you too when you name it.

## Dec 8, 2026 · Pin and delete Heroes group chats
- Pin a group to keep it at the top of the Heroes sidebar. Hover over the row or open its menu.
- Delete a group after one confirmation. Its bots stay, and you can undo from the toast.

## Dec 8, 2026 · Leaner chats that compact by themselves
- **Less to carry on every message.** Tinihero's own instructions in a new chat are about 40% shorter (Claude 2.8k → 1.6k tokens, DeepSeek and other API models 3.5k → 2.1k, ChatGPT 0.9k → 0.6k), with the same rules: ask before anything that goes out, never show secrets, say which model answers, how to use the browser and your computer. Rarely used tools (helpers, Sites, automations) load on Claude only when needed. A plain Claude chat now starts at about 12k tokens instead of 15k.
- **Long chats compact by themselves.** When a chat's context reaches 50k tokens, Tinihero compresses the earlier messages right after the reply, like the Compress button (a summary plus the newest turns), on every brain. One quiet line says "Compacted earlier messages", and a message you queued goes out after it. Change it or turn it off in Settings > General > Compact long chats.
- **Untouched instructions get the short version.** If you never edited your instructions (Settings > Instructions), they switch to the new, shorter default with your name and "about you" kept. Edited ones stay exactly as you wrote them.

## Dec 8, 2026 · Better chat titles and steadier status lines
- **Chat titles.** Tinihero names a chat after the first real exchange. A quick hello keeps it called “New chat.” A name you choose stays yours.
- **Sidebar rows.** Chat titles line up with the running marker and the buttons that appear on hover.
- **Working icons.** A single light sweeps across the still icon and the words. Compacting uses the same style as Thinking.

## Dec 8, 2026 · Heroes read web pages in one go
- **Whole pages at once.** A Hero browsing on its computer now reads a page's whole text in one step (a cinema's program, a listing, an article) instead of scrolling down a screen at a time and looking at pictures. Reading a long program went from about 40 AI steps to 4.
- **No waiting on slow trackers.** A page counts as open once its content is there and the network has calmed down, not when the last ad or tracker finishes.
- **Faster when it does look.** Scrolling moves a whole screen, a scroll can bring its picture along in the same step, several clicks and typing can go in one step, and the Hero's screenshots are small pictures. The same for Claude, ChatGPT and DeepSeek.

## Dec 8, 2026 · Heroes answer like Grok Bot
- **Whole sentences, no flicker.** A Hero's answer now appears a whole sentence at a time, like Grok Bot's messages, instead of fading in word by word. The first sentence shows as soon as it is written, sooner than Grok Bot, which waits for the whole message.
- **Glowing status lines.** While a Hero works, its status line ("Working on it", "Typing…", what it is doing) has a light sweeping across it, at Grok Bot's pace.

## Dec 8, 2026 · The message box is never blank
- **Always a hint.** An empty message box always shows grey words you can't send, also after a stray Shift+Enter, a space or dictation left something invisible in it (that used to make the box look completely empty).
- **New wording.** A new task's box says "Ask Tinihero anything" and now and then suggests an example ("Fix a bug in my app…"), never while you type and not with Reduce motion. Inside a task it says "Continue this task…", and a Hero's box "Message" and the Hero's name.

## Dec 8, 2026 · Tinihero can use your own Chrome (preview)
- **Control your Chrome.** Turn it on in Settings > Browser and add the Tinihero for Chrome extension once (the steps are there). Then Tinihero's AI works in your own Chrome, signed in as you: it opens tabs in a "Tinihero" group, reads pages, clicks, types, takes small screenshots and can use one of your open tabs. Every brain can do it.
- **Always visible, one click to stop.** A tab Tinihero controls has a blue frame and "Tinihero is controlling this tab" with a Stop button. Stop is also in the extension and in Settings. Passwords and card numbers are never read back to the AI.

## Dec 8, 2026 · Computer use is much faster
- **No more waiting on the cursor.** Tinihero's cursor still glides to what it clicks, but the actions no longer wait for each glide: three clicks take about 0.1 s of Tinihero's own time instead of 0.4 s.
- **DeepSeek and other API models drive your Mac faster.** They use the same quick connection as Claude, so a step no longer starts a new program, and a model that can see pictures gets the screenshot right in the reply.
- **Quicker on web pages.** After a click that shows no change yet, Tinihero looks again after 0.15 s instead of 0.6 s, and still clicks again when the page really did not react.

## Dec 8, 2026 · Computer use looks at its work in the same step
- **One step instead of two.** When the AI does something on your Mac and wants to see the result, it now gets the screenshot back with the action itself, so it does not have to stop and ask for one. That saves a whole round trip to the AI each time.
- **Fewer checks.** Tinihero checks its permissions once for a run of steps instead of before every single one.

## Dec 8, 2026 · Tinihero tells you which model really answers
- **The real model, under every reply.** When your own server (or OpenRouter, or Claude) answers with a model other than the name you picked, Tinihero shows it under the reply and on the model button: "Our server (bleeding_edge) · DeepSeek-V4.1-Flash".
- **The AI knows what it runs on.** Ask "what model are you" and it says so plainly: the server, the name you picked, and the model the server reports. Tinihero remembers it for new chats, and for your own server it also checks the server's model list.
- **The right logo.** The model button and menu show the logo of the model that really answers (the DeepSeek whale for a DeepSeek model on your own server), with new logos for Qwen, Mistral, Llama, Kimi, GLM, MiniMax, Gemma, Phi, Cohere, Nemotron and Grok. Profile's activity counts them under their own names too.

## Dec 8, 2026 · Settings opens without starting two programs
- **A lighter Settings.** Opening Settings no longer starts Claude Code and Pi just to read their version numbers. Only Settings > About checks them now, so the first trip into Settings stays quick, also when your Mac is short on memory.

## Dec 8, 2026 · The outside dock is solid
- **Nothing shows through the dock.** When the dock floats beside Tinihero's window, other apps behind it (terminal text, web pages) showed through it and made its icons hard to read. It is now a solid surface in every theme, Liquid Glass included.

## Dec 8, 2026 · ChatGPT chats carry on, and your plans show at once
- **ChatGPT chats work again after Tinihero restarts.** An older ChatGPT chat failed every message with "Codex could not resume this conversation on the selected account", though you were signed in. Your account was fine: Tinihero asked Codex in a way its newest version refuses. Now the chat goes on where it was.
- **A chat never dies.** If ChatGPT really can't open an earlier conversation (deleted, another computer, another account), the chat goes on in a fresh one that still knows what you talked about.
- **Subscriptions show at once.** Settings > Subscriptions shows your accounts right away and marks the ones still being checked ("Ready · checking…"), instead of "Checking accounts…" until the slowest program answered. A program that answers late no longer shows your account as signed out.

## Dec 8, 2026 · Pinned chats get their own section
- **A Pinned section at the top of the sidebar.** Pinned chats move out of Chats and out of their projects and folders into Pinned. It folds and opens like a project, and Tinihero remembers which way you left it. Pin or unpin a chat and it glides to its new place. Drag a chat onto Pinned to pin it, or onto Chats to unpin it. The section is hidden while nothing is pinned.

## Dec 8, 2026 · Heroes chats as easy to read as Grok Bot
- **Bigger, brighter words.** A Hero's chat now uses Grok Bot's sizes: larger white text, roomier rounded bubbles, wider bubbles, Grok's question card and message box, and times like "Yesterday 12:00 AM" between messages. The Hero's pill and Share float over the chat.
- **A bigger Heroes sidebar.** Pinned Heroes are larger tiles, rows have bigger pictures and names, and hovering a pinned Hero shows its name and last words in a small card after a moment, like Grok's.
- **Mentions once.** A Hero named in a message is shown in its colour with its picture the first time, then as plain words. Same on Windows.

## Dec 8, 2026 · A Hero types right under your message
- **"Typing..." sits where the answer will appear.** In a Hero's chat on the desktop, the bot's working line now shows right under your last message and turns into its reply in the same spot. Before, it sat far down above the message box with a big empty gap. Same on Windows.
- **No empty grey dot.** A reply no longer shows as a small empty bubble while its first word is still being written.

## Dec 8, 2026 · Your bot in the dock
- **The dock shows your character.** When the dock floats beside Tinihero's window, its bottom button showed a grey letter instead of your bot. It now shows the same bot as Settings > Profile, in your colour and shape (or your photo).

## Dec 8, 2026 · Pick your character's shape
- **Every bot shape for you too.** Your character dialog (Settings > Profile, click your bot) now has Grok's 13 shapes above the colours. The big bot on top shows your pick live, and after Save your bot has that shape everywhere: the dock, Settings, Profile, Together and on friends' screens.
- **No green or teal.** The colour picker's green and teal are now sky and lavender, for you and for Heroes. A bot that was green or teal shows as sky.

## Dec 8, 2026 · The first sidebar motion is back
- **Switching feels like it did first.** The highlight in the sidebar, the dock, Settings and page tabs slides to the new item with a slight stretch and settles with a tiny bounce. The slower lift-into-glass glide is gone. Same on Windows.

## Dec 7, 2026 · Windows looks and moves like the Mac
- **Thinking shows the same way on Windows.** A working chat shows the same "Thinking" shimmer and step rows as on the Mac, and a Hero's chat looks the same too.
- **Text weights match.** Windows drew every medium label as bold, so the sidebar looked heavy. Labels, titles and body text now look as light or bold as on the Mac.
- **Cleaner corner on Windows.** The minimise, maximise and close buttons sit on a see-through strip, so the window edge, the content card's corner and Liquid Glass show through. They line up with the header.
- **Small Windows words**: "This PC" instead of "This Mac", and Settings says Segoe UI instead of SF Pro.

## Dec 7, 2026 · A softer, liquid selection
- **The selection moves like glass now.** When you switch, it lifts into a clear glass bubble, glides across, and settles back into place, like Apple's Liquid Glass. Before, it sprang and snapped.

## Dec 7, 2026 · Liquid glass, a calmer Automations page and a new home
- **A glass lens marks where you are.** In the dock, the sidebar, Settings and page tabs, the selection glides to what you click, stretching a little on the way. Hover shows a faint ghost of it. With Reduce Motion it just jumps.
- **The dock is frosted glass** floating on the window's edge, and the sidebar has its own tone with a fine line beside it.
- **Automations, Knowledge, Skills and Sites** open with a Discovery header. Automations has chips (All, Active, Paused, Templates, Run history) instead of a list on the left, a calm one-line empty card, and quiet Use buttons on its templates.
- **A calmer home**: your Hero on top, a headline, and the message box right under them in the middle. When you send, the box glides down into the chat.
- **When Tinihero uses your computer**, its cursor and the glow around the screen are Tinihero's blue in every palette.

## Dec 7, 2026 · Projects, a dock and a calmer sidebar
- **Projects, like ChatGPT's.** New project gives a name and a colour; drag a chat onto a project, or right-click > Move to project. Rename, recolour, fold or delete a project (its chats stay). A project only groups chats: where a chat works never changes.
- **A floating dock** on the left: New chat, Home, the areas you pinned, and "..." with every area (pin it, or drag it into place). Usage, Settings and your profile sit at its bottom.
- **Sleeker chat rows.** One line, the title only, plus the unread dot. Hover a row and its buttons sit on the same background; a long name scrolls into view (with Reduce Motion it shows as a tooltip).
- **New chat, Automations and Search** are rows at the top of the sidebar.
- **A new headline each time** you open a new chat ("What are we shipping today?", and at 2 a.m. "Hello, night owl"), with the project chip under the message box.
- **Skills, Connectors and Sites** open with a Discovery header.

## Dec 7, 2026 · The Codex colours are back, with the new sidebar
- **Tinihero looks like Codex again**: its dark greys, blue message bubble, plain answers and message box, and its icons.
- **The new sidebar stays.** Projects as sections with their colour dot, chats with the AI's small coloured mark, search and new chat at the top, and Tinihero's areas under the button next to your name (no icon rail).
- **Heroes keep their Grok-style layout**, in the same Codex greys.
- **Settings > Appearance > Look** still has Tinihero outline (black and white) and Classic (with the icon rail).

## Dec 7, 2026 · A calmer outline and a little colour
- **One thin line instead of the double outline.** The message box, the chat you have open and cards that wait for you get a single soft line; the message box brightens and lifts a little when you type.
- **Lighter chat rows in Code.** No more big logo circles: each row is its title and last words, with the AI's small mark in its own colour at the right.
- **Projects have a colour dot.** Change it with Change icon… in the project's menu.

## Dec 7, 2026 · Tinihero's own look: black, white and the H outline
- **Tinihero is black and white now** (white and black in light mode). The only color left on screen is your Heroes'.
- **The H logo's double outline** marks what matters right now: the message box, a card waiting for you, the chat you have open and the Working pill.
- **Code's sidebar matches the Heroes one.** Each project is a section, each chat a row with its AI's mark and its last words. Search and + are top right; your name and a grid button (Needs you, Automations, Extensions, Sites, Together, Knowledge) at the bottom, in place of the icon rail.
- **Code chats read like a Hero's.** Your message in a solid bubble, the answer in a grey card, charts in black and white. Settings, menus and the model picker match.
- **Prefer the old colors?** Settings > Appearance > Look > Classic brings back the Codex colors and the icon rail.

## Dec 7, 2026 · Heroes on the Mac, like the Grok Bot app
- **A real sidebar for your Heroes.** Pinned Heroes sit big at the top with their names; the rest are in sections ("Agency", "Unassigned") with each Hero's name and its last words. Search and + are top right, your name and a grid button (Heroes computer, Activity, the rest of Tinihero) at the bottom.
- **Right-click a Hero** for Pin, Move to a section (or make a new one), Mark as unread, Rename Hero, Copy conversation ID, Hide from sidebar and Delete.
- **The chat looks like Grok's.** The Hero's name in a pill on top with Share beside it, its messages in grey bubbles, yours in its colour, its questions as lettered cards that fold to your answer the moment you click one.
- **Hover a Hero's message** to react, reply (it goes into the message box, quoted) or copy it. When a Hero names another of your Heroes, the name shows in that Hero's colour with its little face.
- **The message box** says "Message <Hero>" (or "Type your answer, or talk about something else" while it asks you something), with the mic and one round button in the Hero's colour: send, or talk and tap again to send.
- **Create new Hero and Customize** are Grok's smaller sheet now, and they open at once.

## Dec 6, 2026 · A Hero's computer never shows a white box
- **A Hero's browser has a start page.** With nothing open it shows the Hero's character and name, "Nothing open yet", the sites it used last, and a box to search or type an address. The Heroes computer grid shows it too.
- **An address bar when you watch or take over** a Hero's computer, on the Mac and the iPhone: it shows where the Hero is; once you are in control, type an address or a search and press Enter. Back, forward and reload sit next to it, and the Hero's tabs show under it when it has more than one.
- **While the picture is coming** you see a soft "Opening…" line, and if nothing comes or the page is empty, it says so in words.

## Dec 6, 2026 · Bot shapes, like Grok Bot
- **13 shapes for your Heroes.** Create new Hero now looks like Grok Bot's Create new Bot: the bot big on top, "Name your Hero", Grok's 13 shapes (circle, cloud, tilted square, 4-point star, flower, tilted blob, scalloped, egg, pill, triangle, pentagon, splat, hexagon), all shown in the colour you picked, then 12 colours. Create stays grey until the Hero has a name.
- **Shapes melt into each other.** Pick another shape and the big bot smoothly turns into it, eyes gliding to their new spot; a new colour fades in the same way. Click fast and it changes course mid-way without a jump.
- **Every shape is a real bot.** It blinks, looks around, rolls its eyes and turns into the typing dots like the round one. On the narrow shapes the eyes sit a little nearer the middle so they stay on the body.
- **Shown everywhere and the same on both.** The shape shows in the Heroes list, pins, the chat, the status line and calls, on the Mac and the iPhone. Change it later under Customize. Heroes you already have stay round in their own colour.

## Dec 6, 2026 · Heroes mode without the roster page
- **Heroes opens straight into a Hero's chat**, the one you opened last (or your pinned one), like Grok. The big "Heroes" page with the cards is gone.
- **+ in the rail makes a new Hero.** With no Heroes yet, the New Hero sheet opens by itself.
- **The Heroes computer has its own button** in the rail (the screen icon): every Hero's screen, live, or "Not connected" with Pair it. Right-click a Hero for "Its computer".
- **Activity** in the Heroes menu opens the Hero's own activity.

## Dec 6, 2026 · Claude's message bar and attach flow on the iPhone
- **The message bar is Claude's.** While you write it is a taller card: your words on top, then +, the model chip ("Opus 5.5 Medium"), the mic and the white send circle. At rest it is one slim pill.
- **+ is only for attaching.** A glass menu springs out of it: Camera, Photos, Files, Connectors, Skills. The keyboard stays up. How hard the AI thinks is set from the model chip, and approvals moved to the chat's ... menu.
- **Photos open right under the bar**, where the keyboard was. Pick one or more (blue numbers show the order), tap "Attach 1 item", and the keyboard comes back with the photos in the bar. When you send, the photo moves up into your message, above your words.
- **"Thinking" and the step you see while it works are bigger** on the iPhone (16 pt) and on the Mac.

## Dec 6, 2026 · Watch and use the Heroes computer live
- **See every Hero's screen at once.** On the iPhone, tap the Heroes computer chip on the Chats tab. On the Mac, open Heroes. The page shows the Heroes computer: Online, its CPU and memory, and a small live picture of each Hero's own screen with its character and name. A Hero that is asleep stays asleep until you open it.
- **Click into one.** It opens full screen in Watch only. Switch Watch only off to use it yourself. If the Hero is in the middle of a task, Tinihero asks "Take over?" first. The Hero pauses its browser steps while you're in control and carries on when you press Done.
- **Not paired yet?** The chip and the Heroes page say "Not connected" and show the one step to pair.

## Dec 6, 2026 · Bots that never repeat, coloured bubbles and pinned Heroes
- **No more one loop.** Each bot picks its next move at random: a glance, one or two blinks, a head tilt, a little bounce, a peek to the edge, a double take, a nod, a look at you. Two bots are never in step, and no stretch repeats the one before. While a Hero works, Grok's own moves (the dip, the eye roll over the top) are in the mix.
- **Small moments.** A bot hops when you send it a message, droops sleepily when it has been idle a long time, and goes dizzy for a second after a long job.
- **Your messages in a Hero's chat take its colour on the iPhone too**, like Grok Bot: a pink Hero gives pink bubbles, a white Hero white bubbles with dark text.
- **A Hero's replies sit in grey bubbles on the iPhone**, like Grok Bot and the Mac: as wide as the words, never wider than most of the screen.
- **Pin your Heroes.** Right-click (Mac) or long-press (iPhone) a Hero and choose Pin. Pinned Heroes sit big at the top of the Heroes home with their names and the orange star: one in the middle, several in a row you can scroll. Pins are the same on the Mac and the iPhone.

## Dec 6, 2026 · Grok Bot's bots
- **Every Hero and every person is a round bot now**, copied from the Grok Bot app: one colour, two black pill eyes, no mouth. Your own has an orange star.
- **They move like Grok's.** Idle, a bot glances around, blinks and tilts its head now and then. While a Hero works it looks around, dips, rolls its eyes over the top, squints and looks again.
- **The status line in a Hero's chat is its bot.** It pops in with "Working on it", "Mulling it over" and "Planning the next steps", turns into three typing dots while it writes ("Typing..."), and turns back before it fades.
- **Pick a colour, not a character.** New Hero, Customize and your profile offer Grok's six colours. On the Mac and the iPhone.
- The pixel characters and your own character packs are gone from the app.

## Dec 6, 2026 · Instant desktop switches and one mic
- Rail areas, sidebar selections, and Code and Heroes mode open on the first frame.
- The mic puts your words in the message box. The send arrow appears when a message is ready to send.

## Dec 6, 2026 · One live line while Tinihero works (Mac)
- **Steps no longer pile up.** While Tinihero works, one grey line under the latest text says what it is doing right now ("Reading britishmuseum.org/collection"). Each new step takes its place: the old words slide up and fade, the new ones fade in, and the icon turns into the new step's icon (a globe for pages, a pointer for clicks, a magnifier for searches, a page for files, a terminal for commands, a pencil for edits, sparkles for pictures).
- **"Ran 5 steps ›".** Once Tinihero writes again, the steps before it fold into one quiet row. A click opens the list.
- **"Worked for 1m 1s ›" above the answer, like Codex.** When a task finishes, its notes and steps fold under one row above the final answer, so the answer is what you see. A click opens everything again.
- **The "Working" pill keeps its distance.** The live line stays clear of it, and the pill steps aside if you scroll the line under it.

## Dec 5, 2026 · Tinihero for iPhone: ChatGPT's menu and bar
- **A menu that slides in, like ChatGPT's.** The round button at the top left (or a swipe from the left edge) slides it in over the app, which dims and blurs behind it. Home, Heroes, Chats and More on top, then your chats as plain one-line titles. A blue New button starts a chat; search and your profile circle sit next to it.
- **Chats set apart, not one wall of text.** The Chats page shows Projects (a folder each with its last time, its newest chat under it, and a pencil for a new chat there), then Recents. Chips on top switch between all chats and your Heroes computer's Heroes.
- **More.** A grid of tiles for New chat, New Hero, Projects, Needs you, your Mac and Appearance, a gear for Settings, and a Search bar for your chats.
- **The bottom bar is Home, Heroes, Chats and More.** Settings now opens from More's gear and from your profile circle in the menu.
- **Chats on the phone end like the Mac.** A finished turn shows "Worked for ...", the answer and the small icons, with no files-changed card. The changes are still in the chat's "..." menu under Changes.

## Dec 5, 2026 · Pixel characters
- **Every Hero and every person is a little pixel character now**, instead of a flat coloured ball: Hoot the owl, Kage the ninja, Nova the astronaut, Ember the dragon, Merl the wizard and Helmbot. They breathe, blink and do their own thing now and then (the owl flaps, the dragon puffs smoke, Helmbot turns its wheel).
- **A Hero thinks while it works** and does a happy hop when it is done. Picking a character makes it pop.
- **Pick one** in New Hero, a Hero's Customize, and Settings > Profile (the same on the iPhone). With Reduce Motion they stand still.
- **Your own characters**: a folder in Tinihero's settings folder (`dot-packs`) adds more, only on your computer. Friends see one of Tinihero's six in their place.

## Dec 5, 2026 · Each Hero has its own computer, and you can take control
- **Every Hero gets its own computer** on your Heroes computer: its own browser with its own logins, on its own screen, kept apart from your other Heroes. It stays signed in between jobs.
- **It never types your passwords.** When a Hero reaches a login, a code, a captcha or a payment, it stops and shows "Penny needs you: Log in to Gmail" with Take control (your phone tells you too, if its notifications are on).
- **Take control.** The whole window (or your phone's screen) becomes the Hero's browser. Click, type, scroll and paste yourself; on the phone tap, scroll with a finger, pinch to zoom and use the keyboard button. The top says "You're in control". Press Done and the Hero says "Thanks, carrying on" and continues; Cancel and it stops that step and asks you what to do.
- **Watch** any Hero's computer from its chat (the screen button, top right) or its page on the phone. Watching never clicks or types.

## Dec 5, 2026 · Tinihero in the Codex look
- **A new layout, now the default.** A thin icon rail on the left (Home, Heroes, Automations, Extensions, more pages under "..."), a sidebar with New chat, your Heroes, Projects and Recents, and a round message box with "This computer" and Choose project above it. The old sidebar is still there: Settings > Appearance > Layout > Classic.
- **Unread answers get a blue dot**, in Recents and on the Home button. Rest the pointer on a chat to see where it works and how its last answer ends.
- **Search is a palette.** The search icon (or ⌘K) opens one box for quick actions, chats and projects, with tabs to show one kind.
- **The chat menu** has Rename, Pin, Fork chat, Copy (the conversation, its name or folder), Open to the side, Archive and Delete. While it is open, R, P, W and A pick the item.
- **No more "Edited N files" card in a chat.** "Worked for …" stays. The files, their diff and Undo are in the Changes panel (the side-panel button, top right).
- **The usage button** on the rail shows how many tokens you used today, this week and this month.
- **New chat opens in one step.** No fade-in and no old highlight fading out afterwards: the window changes once, in the same frame as your click.

## Dec 5, 2026 · Tinihero for iPhone: Heroes the way you showed them
- **The message bar stays slim.** With the keyboard up it is one line sitting on the keyboard and grows only as you write. The + works: Photos, Camera or Files, and the picture goes to your Mac with the message. The mic dictates on your phone.
- **The model is on the bar.** In a chat with your Mac, the model's logo and name sit on the message bar. One tap opens the picker, grouped by provider like on the Mac.
- **Sending is instant.** Your message shows in the chat the moment you tap send and the keyboard stays up. If your Mac does not take it, the words go back in the box.
- **A Hero writes like ChatGPT.** Its words are plain text on the page (only yours sit in a bubble). When you send, your message moves to the top and the Hero thinks right below it; its first words take that spot and the rest come out word by word at a steady pace, each fading in where it stays. Nothing jumps, nothing reflows, no half-written bold, no cursor and no panel behind the words.
- **Answering a Hero is instant.** Tapping one of its lettered answers folds the card at once. What you type always goes to the Hero as your message, also while a question is open, and the Hero takes it as your answer.
- **Easy to start typing.** Tap anywhere on the message bar to write, not only on the words. The model button is easier to hit too.
- **The bottom bar is always there.** Four plain icons, like ChatGPT's: Home, Heroes (a little character drawn in lines), Chats (every chat on your Mac, by project) and Settings. It stays under every chat too, a brand-new one included, so Heroes and Settings are always one tap away; tap the tab you are on to go back to its first screen. New Hero and New chat moved into Settings. It tucks away under the keyboard.
- **Every Hero is one smooth ball.** A flat ball in the Hero's own colour with two dark pill eyes: no shine, no outline, no other shapes or things to wear. It blinks now and then and breathes a little (still if you turned on Reduce Motion). The same on your phone and your Mac; your Heroes keep their colours.
- **The chat follows along.** Tap the message bar and the chat slides up with the keyboard so the newest words sit right above it. While an answer is written the chat glides down with it, so the last words stay in view; scroll up and it stays put, with a round arrow to jump back down. A chat opens at its end.
- **Just the Hero while it thinks.** No grey box behind it: only the Hero itself, moving, with the small grey words next to it.
- **Your Heroes as a list.** Your own character on top, then your Heroes under small headers (Needs you first), each with its newest words and the time. Search sits above the bar.
- **Make a Hero from your phone.** Tap +, name it, pick one of 12 colours (yellow is new, on the Mac too) and tap Create. It opens its chat and asks its first question.
- **Question cards like the recording.** Lettered rows A to E, a small x, "Or answer in the chat below" (what you type answers it), and once answered the card folds to just your answer. Some ask "Choose all that apply".
- **A Hero's page.** Library, Computer, Connectors, Routines, and a Notifications switch that tells you when it finishes or waits for you.

## Dec 5, 2026 · Tinihero for iPhone: your Heroes come first
- **Tap a Hero to talk to it.** Its chat opens first, with its character and name on top. Tap its name for its page.
- **Characters that wear things.** Pick a character from the Characters grid, or make your own: body, colour, and up to 3 things to wear (glasses, shades, a monocle, a bow tie, a beret, headphones, a sprout, a crown or a bow). Your Mac keeps it, so the Hero looks the same on both. The Mac's Customize sheet has the same Wears row.

## Dec 4, 2026 · Tinihero for iPhone: pin, rename, archive and projects from your phone
- **Long-press a chat** in the list for Pin, Rename and Archive, the same as on the Mac. The "..." menu in a chat has them too. Pinned chats sit at the top, on both.
- **Make a project from your phone.** On a new chat, tap More projects: type a name for a new project (Tinihero makes the folder in its Projects folder), or browse the folders on your Mac and Add one. It shows up in your Mac's sidebar at once.
- **Scrolling at the end of a chat is calm.** Pushing past the bottom no longer makes the chat jump or the arrow button blink.

## Dec 4, 2026 · Heroes that run all day and night
- **Your Heroes can live on an always-on computer.** Settings > Heroes > Heroes run on: This Mac, or My Heroes computer. On the Heroes computer they keep working while your Mac sleeps or is closed.
- **Pair it once.** On the Heroes computer run helm-dots pair, then type its address and the 6-digit code in Settings > Heroes. It goes over Tailscale only.
- **Move your Heroes there in one click.** Their chats, jobs, notes and schedules go along. Their folders stay on this Mac too.
- **Nothing else changes.** The Heroes screens, their chats, setup questions and the cards that wait for your OK work the same; everything you do goes to the Heroes computer.
- **On your iPhone too.** Settings > Heroes computer: pair it the same way and the Heroes tab shows the Heroes that live there.

## Dec 4, 2026 · Tinihero for iPhone: a new chat just starts
- **Type and send, that's it.** A new chat on the phone starts right away with no folder, the same as No folder on the Mac (Tinihero makes its own folder when it needs one). Picking a project is still there if you want it.
- **Less noise in the lists.** Chats without a project show only their time; the project name shows when there is one.

## Dec 4, 2026 · Tinihero for iPhone: a new look, and your Heroes on your phone
- **Chats look like ChatGPT.** Each answer shows how long it worked, its steps folded into one line, and a card with the files it changed. Tap the card to see what changed, line by line.
- **Ask me first or Full access, from the phone.** The top of a chat has a small menu to switch.
- **Your Heroes on your phone.** A Heroes tab lists them with what each one is doing. Open one to see today, what waits for your OK, its schedule and what it knows.
- **Answer its questions there.** Setup questions come with lettered answers, just like on the Mac. Tap one, or write something else.
- **Review what it wants to send.** Send it, Make changes (write what to change) or Don't send. Nothing goes out without you.
- **Read and fix its job.** Open its job or a note, edit it, Save. It is saved on your Mac at once.

## Dec 4, 2026 · Heroes: helpers that work on their own
- **Make a Hero with a name and a look.** It shows up under Heroes in the sidebar and opens its own chat, where it asks you what it should do.
- **It sets itself up with you.** It asks one question at a time: its job, an app to use (like Gmail), a time to run, things to watch for and how often to check, and which AI to use. Pick a letter (or press it) and Done; each answer is saved at once and folds to one line.
- **It starts by itself.** On a schedule, when your site stops answering, when a new GitHub issue or pull request comes in, or when a client emails you. Tinihero does the checking; the AI only wakes up when something happened.
- **It always asks before it sends or posts.** Emails, messages, comments and public posts wait for you in its chat and in Needs you: Send it, Make changes (write what to change) or Don't send. Code, pushes and merges run without asking.
- **You can read and fix what it knows.** Its Memory panel shows its job and notes as plain files you can edit.
- For now Heroes run while Tinihero is open on this Mac.

## Dec 4, 2026 · Tinihero for iPhone: new chats, pictures, a working preview
- **Start a chat from your phone.** The first screen is a new chat: pick one of your Mac's project folders (or No folder) and a model, type, send. It starts on your Mac too and opens on the phone.
- **All your chats in a side drawer.** Tap the circle at the top left or swipe from the left edge. A green New button and search sit at the bottom.
- **The live preview works on a real iPhone.** Tinihero now passes your site through itself, so a dev server that only listens on your Mac, or that the firewall blocks, still opens on your phone. No site yet? It says so in plain words.
- **See the pictures the AI makes.** They show right in the chat. Tap one to see it full screen, pinch to zoom, then share it or save it to Photos.
- **The keyboard gets out of the way.** Tap anywhere outside the message box and it goes down. What you typed stays, even when you leave the chat or close the app.
- **A sleeker look.** True black in dark mode, your messages in one flat bubble, plain answers with a quiet copy and share row, floating glass buttons on top.
- **It reconnects by itself.** After the phone was in the background, or your Mac was asleep, it picks the connection back up without a tap.

## Dec 4, 2026 · Tinihero for iPhone: easier pairing, Liquid Glass, the working line
- **Pairing works on a real iPhone.** It used to fail with "Could not reach your Mac" even when everything was on. Fixed.
- **Scan with the normal Camera app.** Point the iPhone's camera at the QR code in Settings > Phone and tap the banner: Tinihero opens and pairs.
- **Just the 6 digits.** Type the code and the phone finds your Mac by itself (same Wi-Fi), or uses the Mac it paired with before. An address is only needed behind "Enter address".
- **When pairing fails, it says why.** A small line under the message: timed out, refused, or blocked by iOS.
- **Apple's Liquid Glass.** Buttons, the message bar, the top bar and the tab bar use iOS 26's own glass. The keyboard slides up with no black edges.
- **Watch it work, like on the Mac.** The same moving dots, funny word ("Foghorning…"), what Tinihero is doing and the seconds, plus the "Working · 7s · 4 steps" pill. "Worked for 4s" when it is done.
- **Pick a model like on the Mac.** Tap the model under the message box: provider logos on top, the models below with Subscription or API, then Effort. Picking a model closes it.
- **Calmer chats.** No changes card under every message: one small "Changed 3 files" line per turn, and nothing for made pictures or scratch files.

## Dec 4, 2026 · Your Tinihero chats on your iPhone
- **Reach this Mac from my phone.** A new switch in Settings > Phone (off until you turn it on). Pair a phone with the QR code or the 6-digit code, and Tinihero for iPhone shows your chats from this Mac.
- **Only over Tailscale.** Tinihero listens only on your Mac's Tailscale address, so nothing on your Wi-Fi or the internet can reach it. Your chats go straight from your Mac to your phone, never through anyone's server.
- **Do the important things from the couch.** Watch a chat as it works, send a message, press Allow or Deny on Tinihero's questions, switch the model, Stop, look at the changes, and open the live preview of your site.
- **You stay in charge.** Each phone has its own key. Remove a phone in Settings > Phone and it is shut out at once.

## Dec 4, 2026 · Pictures open inside Tinihero
- **Click any picture in a chat to see it big.** A picture the AI made, one you attached to your message, or a screenshot from computer use or Roblox opens in a viewer inside Tinihero, like ChatGPT's. "Open full size" opens it there too, instead of in another app.
- **Step through every picture in the chat.** The arrows (or ← and →) go to the next and previous picture, and the top says where you are, like "2 / 3".
- **Zoom in to check the details.** Pinch, scroll or double-click to zoom, drag to look around, and 0 or "Fit" to see the whole picture again.
- **Save, copy or find the file.** Save as puts a copy where you choose (Downloads first), Copy picture puts the picture itself on your clipboard (⌘C works too), and Show in Finder points at the file.
- **Close it any way you like.** The X, Esc, or a click outside the picture. Keyboard and screen readers work throughout.

## Dec 4, 2026 · Switch AI mid-chat and it keeps up
- **No more "Couldn't find the earlier ChatGPT conversation".** Switching a chat from Google AI to ChatGPT (or any AI to another) no longer shows that red line. Each AI keeps its own conversation, and Tinihero only ever hands an AI its own.
- **The new AI knows what was said.** When you switch AI in the middle of a chat, the one you switch to gets a short summary of the messages it missed, so it carries on instead of starting from nothing. Your messages show only what you typed.
- **Switching back picks up where it left off.** Go back to an AI you used earlier in the same chat and it continues its own conversation, plus a summary of what the others said since.

## Dec 3, 2026 · Google AI plans work again, on Google's Antigravity
- **Logging in with your Google AI plan works again.** Google shut off Gemini CLI for personal Google accounts, so "Log in with subscription" on Google ended with "This client is no longer supported". Tinihero now uses Antigravity CLI, the program Google moved Google AI Pro, Ultra and free accounts to. Press Connect once: Tinihero downloads it (checked against Google's own checksum) and Google's sign-in page opens.
- **Everything else stays the same.** Your plan's Gemini models show up in the model menu, chats run steps and edit files, Ask me first still shows its cards, Plan mode only plans, and computer use works. Disconnect now really signs Antigravity out.
- **Plain words when Google says no.** Over the limit, Google's servers busy, a blocked account, a country Google does not serve, or a sign-in that needs doing again: each gets one line that says what happened and what to do, with the Gemini API key as the way around.
- **Gemini API keys are unchanged.** They run on Tinihero's own engine, as before.

## Dec 3, 2026 · The newest models from every provider
- **GPT-6.2 Sol and GPT-6.2 Astra.** They are in the model menu for your ChatGPT plan and for an OpenAI key. On ChatGPT, GPT-6.2 Sol is the one Codex itself starts with.
- **Gemini 4 Neon, Carbon and Hydrogen.** With a Gemini key you get Google's new Gemini 4 models. Your Google AI plan shows the newest models Gemini CLI offers.
- **New models show up by themselves.** ChatGPT, Google AI, GitHub Copilot and OpenRouter tell Tinihero which models they have, and the menu shows that list, newest first. When they add a model, you see it without updating Tinihero.
- **A clear line when Google says no.** If Google turns the Gemini sign-in away because the account hit its limit, Tinihero now says that in plain words (it is Google's limit, not a Tinihero problem) and what to do: wait a few minutes and press Connect again, or use a Gemini API key.

## Dec 3, 2026 · Computer use on ChatGPT, Google AI and Copilot
- **Every AI that can use tools can now use your computer.** Chats on your ChatGPT, Google AI or GitHub Copilot plan get Tinihero's computer tool, the same one Claude and the API-key models already had. Ask "which apps are open?" or "write this in TextEdit" and you see the same "Used computer" steps.
- **The same rules everywhere.** Settings > Computer use switches it off for every AI. Ask me first still asks "Let Tinihero use TextEdit?" once per app, and only Tinihero asks: the other program never shows a second card. Passwords and card numbers stay off limits.
- **Plan mode keeps the computer still.** While an AI is only planning, it may look at your apps but not click or type, on every AI.

## Dec 3, 2026 · Computer use on school and work PCs
- **Tinihero says why, instead of "not available".** On many school PCs, Windows Security checks or blocks Tinihero's small helper (helm-tools.exe) the first time it runs, and computer use quietly stayed off. Settings > Computer use now says so in plain words ("Windows blocked Tinihero's helper. Allow it in Windows Security, then press Try again"), and the AI tells you the same steps when you ask it to use an app.
- **Try again, and more patience.** Tinihero now waits up to 30 seconds for the helper and tries twice, tries again when you start a chat, and has a Try again button. An open chat picks computer use up with your next message: no new chat needed.
- **A log of what happened.** Every check is written to native-tools.log in Tinihero's data folder, with the real error, so a stuck PC can be fixed without guessing.
- **Speaks Windows.** On a PC the computer tool talks about Notepad and Ctrl+S instead of Mac apps, opens apps by their Start menu name ("open Roblox" finds Roblox Player), and clicks land where the AI aimed in a screenshot.

## Dec 3, 2026 · API-key chats: Claude on OpenRouter works, and models see your pictures
- **Claude through OpenRouter works again.** Every Claude model on OpenRouter failed with "404 Not Found", whatever the key. Tinihero sent those requests to the wrong address. Now they go to the right one.
- **Models that can see pictures get them.** OpenRouter models that take images now get your pasted screenshots, browser screenshots and computer-use screenshots. Tinihero used to swap them for "(image omitted)". Text-only models still get the short note, as before.
- **Your own server can see pictures too.** In Settings > Models, "Your server" has a new "Can see images" switch. Turn it on for a vision model in LM Studio, Ollama or a company gateway.
- **More free models really do the work.** Qwen3-coder, GLM and models that answer with a JSON block now run their steps for real, the same way Tinihero already rescued three other formats.
- **Errors that say what really happened.** Using up OpenRouter's free daily requests now says to try tomorrow, not "in a moment". Running out of credit, an account check (error 403), a model without tool support and a chat that grew too long each get their own plain line, instead of "your key was turned down" or raw code.

## Dec 2, 2026 · ChatGPT pictures show up, and a Fast switch
- **Ask ChatGPT for a picture and it appears in the chat.** Codex was already making the image, then telling the model you could see it, while Tinihero dropped the result. You now see "Making an image" while it works, then the picture. Click it to see it bigger, or open it full size or in Finder. It is still there when you come back to the chat.
- **Fast, next to the model.** On ChatGPT models that offer it, a Fast switch asks OpenAI for quicker answers (about 1.5x to 2x). It uses up your ChatGPT plan's limits faster, so it stays off until you turn it on. Each chat remembers its own choice.

## Nov 16, 2026 · ChatGPT uses the Codex you already have
- **No second download on a Mac with the ChatGPT app.** The ChatGPT app carries OpenAI's Codex inside it. Tinihero now finds that copy and uses it, so connecting your ChatGPT plan no longer downloads Codex again.
- **Already signed in = already connected.** If you signed in to Codex through the ChatGPT app, Settings > Models shows "Connected" right away, with no sign-in step, and says "Using Codex from the ChatGPT app".
- **A too-old copy is skipped, with the reason.** If the ChatGPT app's Codex is older than Tinihero needs, Tinihero says so in one line and downloads a newer Codex instead. Tinihero never changes or deletes anything inside the ChatGPT app.

## Nov 16, 2026 · No more hidden freezes
- **A stuck AI never looks busy again.** Sometimes the AI company's server keeps a reply open and sends nothing. Tinihero used to keep showing "Working" with a ticking timer for up to an hour. Now, after a minute of nothing, the line turns amber and says so: "No word from Claude for 2m 10s".
- **Tinihero unsticks it for you.** After 5 quiet minutes Tinihero cuts that request and asks the AI to carry on, and you get a quiet notification. If it is still silent 5 minutes later, Tinihero stops the task and says plainly that the service is not answering, so you can try again or pick another model.
- **Your question gets through.** While a reply is quiet, a message you typed shows "Stop and send": one click stops the stuck reply and sends your message at once. The AI is told how long it really waited, so its answer is the truth instead of a guess.
- **Real work shows as work.** When the AI is thinking or writing a long file, the line says "Thinking" or "Writing Hero.tsx (340 lines so far)" instead of looking frozen.
- **The right error words.** A problem on OpenRouter or your own server no longer says "Can't reach DeepSeek. Is Tailscale on?". And a connector tool that never answers now gives up after 10 minutes instead of holding the task forever.

## Nov 12, 2026 · OpenRouter models do the work instead of typing it out
- **Free models that wrote their steps as text now really do them.** Some OpenRouter models (the free NVIDIA and Baidu ones, for example) typed their tool calls into the answer as code-like text, then made up the result ("The file was written successfully") while nothing ran. Tinihero now spots that, runs the step for real and gives the model the true result. If the text cannot be read, Tinihero asks the model once to do it properly; if it still will not, you get one plain line saying so, never a screen of raw markup.
- **Models that cannot use tools are marked.** The picker says "Chat only, can't use tools" next to them, and a chat on one tells you plainly when a task needs tools, with a suggestion.
- **OpenRouter models know what they can do.** Tinihero now reads each model's real abilities from OpenRouter (tools, thinking, longest reply), so thinking levels work on models that think.

## Nov 12, 2026 · Tinihero 0.1.11: long tasks stop lagging
- **A long task no longer slows the whole app.** When a turn had unpacked thousands of files (an install, a toolchain), the task monitor listed every one of them, and each keystroke redrew 178,000 things on the page: typing stalled for up to 2 seconds. Its lists now show 30 rows with "Show more", and a turn keeps at most 500 file names (the rest is a count: "Edited 2,988 files"). The same chat now draws under 3,000 things and types at a steady 60 frames a second.
- **Turns start at once again.** Before and after each turn, and after each edit, Tinihero photographs the folder for Undo. It used to re-read every file each time: 12 seconds per photo in a folder with a 1 GB toolchain, before the AI even began. Tinihero now keeps its own index and only re-reads files that changed: 0.2 seconds.
- **The photo itself is native now.** Tinihero's small native tool walks the folder on all cores and lets git read only the changed files, so the result is exactly what git would make. About 1.6 times faster than running git, on Mac and Windows; git is still used when the tool is not there.
- **Saved chats got smaller.** A chat that carried those file lists shrank by a third on disk.
- **Chats are now saved by Tinihero itself, not by the window.** They used to sit in the browser's storage, written whole after every pause and capped at 10 MB, after which nothing was remembered. Now only the chat that changed is handed to Tinihero, which keeps them in its own file with no cap. Your chats move over by themselves the first time you open this version.

## Nov 12, 2026 · Pick a model by its company
- **The model button now opens five logos.** Anthropic, ChatGPT, Gemini, OpenRouter and Your own API. Click one and you see only that company's newest models, each marked "Subscription" or "API" so you know how it runs.
- **Connect right there.** A company you have not set up shows "Log in with subscription" and "Use API key". Paste the key in the box, it is saved only on this computer, and its models appear at once.
- **Gemini is in.** Gemini 3.1 Pro, 3.8 Flash and 3.5 Flash-Lite on your own Google key.

## Nov 11, 2026 · Updates you can watch, and that land
- **You see the update coming.** As soon as there is a new Tinihero, it downloads in the background and a small card shows how far it is: percent and megabytes. "Restart to update" only appears once it is fully downloaded and checked.
- **Quitting never wastes the download.** Close Tinihero half way and it carries on where it stopped next time. Close it after the download and it is not downloaded again.
- **Restart to update really lands.** Tinihero reopens from where it is installed, checks it is the new version, and if not says so in one line with Try again and Download from GitHub.
- **An old copy of Tinihero can no longer open instead of the new one.** If an old Tinihero somewhere else starts, it opens the one in Applications and closes itself.

## Nov 11, 2026 · See and type into a friend's chats
- **Your friend's chats show up in the project you share.** Under a shared project in the sidebar you see each friend's chats for that project, marked with their character. Click one and you watch it live: their messages, the AI's steps and its answer as it works.
- **You can type into a friend's chat.** What you type runs on your friend's computer, with their AI, in that chat. Their Tinihero shows your name on the message. While it works, Enter queues and ⌘Enter steers, like in your own chats.
- **Only friends you checked get in.** The first time, both of you click "Share chats with …" and compare three words on your screens. If they match, press "They match". Someone who only got hold of the share code sees nothing and can run nothing.
- **You keep a switch.** Settings > Together > "Let friends type into my chats". Off means friends can watch but not type. The same page lists your friends, each with Remove.
- **Only shared projects.** Chats in your other projects never leave your computer, and nothing is kept on a server.
- **If your friend is offline** their chats stay in the sidebar, greyed, and say so. If their Tinihero is too old it says "needs to update Tinihero to share chats".

## Nov 11, 2026 · Tinihero stops going in circles while it waits for you
- **A question from Tinihero really waits for you.** When Tinihero asks "Delete this?" the card used to stop working after 5 minutes, and the AI was told something untrue and tried again. Now Allow works whenever you click it.
- **If you never answer, the AI hears the truth.** It is told Tinihero asked you and got no answer, so it does other work or asks you, instead of guessing. The old card goes away, so you cannot click a question nobody is waiting on.
- **The AI knows about the Mac's folder question.** The first time a task touches Downloads, Desktop or Documents, your Mac asks you to allow it. The AI now tells you to click Allow instead of carrying on as if it worked.
- **Long files no longer get thrown away on DeepSeek and the other API models.** The AI writes a long file in parts. If a reply is still cut off, it is told why and what to do, not to send the same thing again.
- **Word, Excel and PowerPoint skills work on a plain Mac.** Their helper scripts no longer need an extra Python package that most computers do not have.
- **The website check says how long it will take** before it starts, so a quiet minute is not mistaken for a freeze.

## Nov 11, 2026 · Next update
- **The AI stops going in circles when a step did not work.** Tinihero used to tell it "clicked" or "typed" when nothing had happened, or gave it a wrong reason. Now it says what really happened: typing that did not show up is said, an app the AI just opened stays the app for the rest of its steps (no more "menu needs the app"), and a badly written step is read anyway or named so the AI can fix it at once.
- **Annotate closes by itself when the AI starts using the page.** The marking tool in the browser used to catch the AI's clicks while the AI was told they worked. Your comments stay in your message.
- **Fewer "Helm Computer stopped" errors.** When the helper app restarts (for example right after you give it a permission), Tinihero quietly asks again instead of failing the step. If it really fails, the AI is told why.

## Nov 11, 2026 · Clicks that really click
- **Tinihero's clicks in Chrome open things now.** Before, a click on a web page often only hovered: the link showed its address at the bottom and nothing opened, so the AI went the long way round. Tinihero now gives the window the keyboard first, like a real click does.
- **A click aimed at a screenshot lands where the AI aimed.** Tinihero's pictures of a window are smaller than the window. It used to click by the picture's numbers, so the click landed up and to the left of its target.
- **Tinihero notices when a click did nothing.** A link showing its address or a tooltip popping up no longer counts as "it worked". Tinihero clicks again itself, and only if that still does nothing does it tell the AI.
- **Faster clicks and keys.** Tinihero waited a second and a half before every click or key press in another app. That wait is gone.
- **One more time: computer use permissions.** This update changes the Helm Computer helper, so macOS asks for Accessibility and Screen Recording again. Settings > Computer use > Set up computer use does it in a few seconds.

## Nov 11, 2026 · Tinihero 0.1.10
- **Work together no longer gets stuck on "Syncing…".** If Tinihero cannot send your changes to GitHub it now says so in plain words on the pill and the Together page ("Can't send 130 MB to GitHub, so the share is stuck"), with a Try again button, and it stops retrying in a loop. Your friend's changes still arrive meanwhile.
- **Tinihero asks before sharing a lot of new files.** More than 200 new files or 25 MB at once is held, and you choose Share them or Keep private. Leftovers from tools (a browser profile, caches) are never shared at all.
- **Your friend shows as working the moment they send a message**, also when their chat runs on its own copy.
- **The browser works with Gemini, OpenAI and the other API-key models on a PC without Git.** Before, those models could only open websites when Git for Windows was installed. Now they get the browser as real tools, the same way Claude does.
- **Computer use is on for Windows.** The AI can read and control Windows apps, with the same safety questions as on the Mac. Switch it off in Settings > Computer use.
- **Tinihero says why a command cannot run.** On a PC without Git for Windows the AI tells you to install it (no administrator needed) instead of failing quietly.

## Nov 10, 2026 · Tinihero 0.1.9
- **Skills is now Extensions.** One page with two tabs, Skills and Connectors.
- **Add skills from a market.** Browse skills from Anthropic and a few open-source makers Tinihero trusts, with each maker's logo. Click one to see what it does, who made it, its licence and any scripts it runs, then press Install.
- **You choose how chats use a new skill.** "Only when I pick it" (from the / menu) keeps chats lean; "Use in every chat" lets the AI pick it by itself. You can change it later.
- **Skills from trusted makers stay up to date by themselves** and tell you what changed. Anything else shows an Update button.
- **Add a skill from a GitHub link or a folder** with the green Add skill button. Installed shows everything you have, each with its own on/off switch.
- **Add apps the AI can use, like Notion, Linear, GitHub or Figma.** Open Extensions > Connectors (or type /mcp), pick one from Tinihero's list or from GitHub's big list of servers, read the short card (what it does, who made it, what it can reach) and press Install.
- **Sign in on the service's own page.** Tinihero opens it in your browser and waits. Tinihero never sees your password, and your sign-in stays private on your computer.
- **GitHub uses the gh sign-in you already have.** No token to paste if gh is signed in.
- **Add your own.** Add connector takes a command or an address, or a block of JSON copied from a server's instructions.
- **Lighter chats.** The AI now looks up a connector's tools only when it needs them, so having a few switched on no longer slows every message.
- **Your connectors now work with DeepSeek, OpenAI, Gemini and every other model, not just Claude.** Tinihero loads a connector's tools only when a task needs them, so switching one on keeps your chats fast and cheap.
- **Tinihero checks websites at real phone size.** The AI takes a true phone-size picture of the page without touching your browser panel, and DeepSeek and the other models check once near the end instead of after every small change, so tasks finish sooner.
- **A new built-in skill: /ui-ux.** The AI looks up colors, fonts, styles and UX rules when it designs a screen, instead of guessing.
- **Tinihero tells you what it is doing.** The line under a working chat shows a silly word, what Tinihero is busy with right now, how long it has been working and how many tokens it has written.
- **Tinihero says what it is about to do.** Before each bit of work it writes one short line, like "Now fixing why the popup never shows".
- **Watch the code change live.** Every edit shows up as a small card with the red and green lines. Older cards fold away, and a click opens them again. Files that hold keys or passwords only show their name.
- **Less noise.** Files Tinihero read and commands it ran fold into one quiet line. Click it to see them all.
- **Skills show by name.** When Tinihero opens a skill you see "Used the taste skill" on a line of its own, with a small green dot.
- **The Dynamic Island shows it too.** Hover over it and you see what Tinihero is doing and the last thing it said.
- **Calmer while it works.** The dots under the chat are the only thing that moves. A running step shows a quiet circle that turns into a check.
- **No more endless "Thinking...".** If a command stops responding, Tinihero cuts it off after 2 minutes, says so on that step, and the AI carries on.
- **Fill a knowledge base by talking.** Press Tell Tinihero on a knowledge base and say what you have. A file, a folder, a web page or a note all work.
- **Save from any chat.** Say "save this to Hackathon" and Tinihero does it, no attaching needed. Name one that does not exist and it checks with you before making it. On Ask me first you get the usual card.
- **Secrets stay out.** When you ask by talking, Tinihero refuses .env files, keys and databases. Removing something is still only your click.
- **Links in your messages are clickable.** Every web link in a chat now shows the real address and asks before it opens in your browser.

## Nov 9, 2026 · Tinihero 0.1.8
- **Share a project with one code.** Your friend types the code and Tinihero adds them to the project on GitHub for you.
- **Updates install by themselves.** Close Tinihero and the new version is there next time. If an update can't finish, Tinihero says why.

## Nov 9, 2026 · Updates that look after themselves
- **Tinihero updates when you close it.** Once a new version is ready it installs by itself the next time you close Tinihero, and if an update ever fails the card tells you exactly why and gives you the installer.

## Nov 9, 2026 · Share codes add your friend on GitHub
- **Your friend only needs the code.** When they enter it, Tinihero adds them to the private GitHub project by itself, for 24 hours after the code was made. After that, press New code on the Together page.

## Nov 9, 2026 · Tinihero 0.1.7
- **Tinihero comes with skills now.** Design, taste, writing, fixing bugs and working with PDF, Word, Excel and PowerPoint files. The AI uses them when the job fits, and you can see them all on the Skills page.
- **The terminal takes every click.** Clicking anywhere in the panel gives it the keyboard, and a slow start no longer closes it.

## Nov 9, 2026 · Five more built-in skills
- **Tinihero now reads, makes and edits office files.** The AI picks up /pdf, /word, /excel and /powerpoint by itself when a job involves those files.
- **Tinihero installs nothing for you.** These four use free programs like Python or LibreOffice. If your computer is missing one, the AI tells you which one and how to get it, and waits for your yes.
- **A better way through hard bugs.** /diagnosing-bugs starts when something is broken or slow, and finds the real cause before changing any code. Switch any of them off on the Skills page.

## Nov 9, 2026 · Built-in skills
- **Tinihero now comes with four skills.** The AI uses three by itself when the job fits: taste for websites, design for apps, writing for anything people read. The fourth, grill-me, questions you hard about a plan, and only starts when you ask. You can also type /taste, /design, /writing or /grill-me, and switch any of them off on the Skills page.

## Nov 9, 2026 · Terminal clicks
- **Clicking anywhere in the Terminal lets you type.** The space around the text, the tab bar and the edge you drag to resize all hand the keyboard back to the Terminal now. It also no longer folds itself away when a shell takes a moment to start.

## Nov 9, 2026 · Tinihero 0.1.6
- **Work together is on for everyone.** Copies of Tinihero that were built by hand now update to the official version, so sharing a project with a friend works.

## Nov 9, 2026 · Tinihero 0.1.5
- **Importing a huge file no longer freezes Tinihero.** Adding a 50 MB document to a knowledge base used to lock the app for about 4 seconds. Now the app keeps moving the whole time.
- **Busy websites stay calm.** A dev server printing thousands of log lines reaches the window a frame at a time, and opening a project never waits on the disk to look for sites.
- **Safety checks without waking the app.** Claude's commands are now checked by Tinihero's small native tool, using the same rules as before.
- **Tinihero's tools talk to it more privately.** They use a private local socket instead of a network port whenever they can.

## Nov 9, 2026 · Long chats stay light
- **Very long chats no longer weigh anything down.** Tinihero now keeps only the part of a chat you can see in the page, so a chat of 300 huge messages costs the same as a short one. The way the chat list is drawn was rebuilt.
- **The whole chat scrolls in one go.** No more "Show earlier messages" or "Show later messages" buttons, and the scrollbar shows the real length of the chat.
- **What you open stays open.** A tool step or a code block you opened is still open after you scroll away or switch chats. A half-written edit or a selection stays too.
- **Code over 80 lines folds.** It shows its first 80 with a Show all button. Find in chat opens the block when a match is further down.

## Nov 8, 2026 · Tinihero 0.1.4
- **Smoother scrolling in very long chats.** Scrolling stays smooth through huge answers, code and tool output. What was slowing it down is fixed.
- **Huge code blocks fold.** Code over 150 lines shows its first 80, with a Show all button. Copy still copies everything, and find in chat still reaches the hidden lines.
- **Long tool output and diffs fold too.** Open a tool step or a big diff and you see the start right away, with Show all for the rest.

## Nov 8, 2026 · Tinihero got faster
- **Faster.** The slow parts of Tinihero are rewritten in Rust. The tools the AI runs start about 15 times quicker now, and switching between long chats feels instant.
- **First message in a chat starts sooner.** Tinihero gets the AI ready while you type, so your first message doesn't wait for it. If you don't send anything it stops by itself.
- **Safer commands.** If Tinihero can't check a command the AI wants to run, the command doesn't run. Before, some of them went through.
- **Shared projects are safer too.** If Tinihero can't check who is editing a file, it won't edit it. That stops you and a friend from overwriting each other.

## Nov 8, 2026 · Compress context looks calmer
- **A blue "Compacting…" while a chat compresses.** It's the usual thinking dots in blue, then the usual quiet line, like "Conversation compressed · 26k → 3k".
- **Fixed.** After you switched chats, new text could stop scrolling into view. A chat now follows along again.

## Nov 8, 2026 · Tinihero 0.1.2
- **Dictation on Windows.** Click the mic or hold Ctrl+Space and talk. It downloads a speech model once (about 148 MB) and after that your voice stays on your PC.
- **See your friend from inside a chat.** In a shared project, a small pill at the top right shows their character and what their Tinihero is doing. You get one pill per window, however many chats are open.
- **Tinihero waits for your friend.** If they are editing a file you asked to change, Tinihero says who it is waiting for. When their change reaches a chat of yours, you get one quiet line.
- **Rounder characters.** They look like soft little toys now, with bigger eyes. They only react when your pointer is on them.
- **Short codes work.** A friend can join with your short code as soon as you share it. Before, Tinihero could wrongly say your Tinihero was closed. If a code still cannot get through, Tinihero now says why.
- **Compress context works on Claude and DeepSeek.** The button in the context meter and typing /compact both shrink a long chat, and you see the result straight away.
- **Drop files anywhere on a chat.** No more aiming for the message box. In split view, the chat under your pointer gets the file.
- **A calmer Goal mode.** The turn counter is gone. A goal now shows a live clock above the message box, with edit, delete and pause right next to it. If a goal runs very long, Tinihero pauses to save your usage and you can press Keep going.
- **/clear really clears.** The chat goes empty and any goal ends. Your old messages are still saved: click Show on the "Earlier messages hidden" line to see them.
- **Your Activity grid now shows tokens.** Settings > Profile counts the tokens of every model you use, Claude and DeepSeek together, and it fills in your past Claude and DeepSeek history. Hover a day to see the total and each model's share.
- **Own copy, if you haven't tried it.** Under the message box of a new task, switch Local to Own copy and that chat works in a private copy of your project.
- **Fixed.** A second shared project no longer says Offline by mistake.
- **Fixed.** The buttons at the top left work again on Mac: hide or show the sidebar, Back and Forward.
- **Fixed.** Dragging a chat that is already open no longer offers a split it can't make. It now says Already on screen, and letting go takes you to that chat.
- **Fixed.** If a DeepSeek compress hangs, Tinihero now stops it after 5 minutes and the chat keeps working. Before, the chat refused every message until the compress gave up by itself. Pressing Compress twice now just says it's already compressed.

## Nov 8, 2026 · Compress context works everywhere
- **Compress context works on Claude and DeepSeek.** The button in the context meter and typing /compact both shrink the conversation, also in a chat you reopened after restarting Tinihero, and each split works on its own chat.
- **You can see it happening.** The meter says Compressing…, then a quiet line in the chat shows the result, like "Conversation compressed · 26k → 3k", and the meter drops straight away.
- **It always tells you why not.** If the AI is still working, the chat is too small or Claude can't do it, you get one plain sentence instead of nothing.

## Nov 8, 2026 · Drop files anywhere on a chat
- **No more aiming for the message box.** Drop a photo or file anywhere on a chat, on the messages, the header or an empty spot, and it attaches to that chat's message box.
- **Split view knows where you dropped it.** The chat under your pointer gets the file, and it lights up with "Drop to attach" while you drag.
- **Chats still split.** Dragging a chat from the sidebar still opens it beside the others. Only real files attach.

## Nov 8, 2026 · Tinihero 0.1.1
- **Together.** Share a project with a short code like HELM-7K2Q-XM9 and your friend types it in. Everyone gets a little character that looks around and blinks.
- **Split view.** Up to 4 chats side by side, all working at once. Press ⌘D, or Ctrl+D on Windows.
- **Dictation on Mac.** Click the mic and talk. It's free and your voice never leaves your Mac.
- **Goal mode.** Give a task a goal and Tinihero keeps going by itself until it's done. It stops at 20 turns unless you change that.
- **Connectors.** Tools you already set up for Claude Code can now work in Tinihero. They stay off until you switch one on.
- **Find and Archive.** ⌘F (Ctrl+F on Windows) searches the whole chat. Archive hides a task without losing it.
- **Computer use on Mac.** It works faster now and has its own cursor, so you can see what Tinihero is doing. Your real pointer stays where you left it.
- **Dynamic Island.** It folds away the moment your pointer leaves.
- **Add workspace.** Drop a folder on the window to add it.
- **Own copy.** A chat can work in its own private copy of your project, so it can't get in the way of your other chats. When it's done, you see the files first and then bring them back.

## Nov 8, 2026 · Give a chat its own copy of the project
- **Own copy.** Under the message box of a new task, switch Local to Own copy. That chat works in a private copy of your project, so it can't collide with your other chats.
- **Bring changes back.** When it's done, a button above the message box shows you the files first, then brings them into your project.
- **If both sides changed the same lines,** Tinihero says so in plain words and nothing changes. Let Tinihero fix it sorts it out inside the copy.
- **Settings > Copies** lists every copy with its size, age and whether its work came back. Tinihero keeps at most 15 and never throws away work that hasn't come back.

## Nov 8, 2026 · Goal mode: keep going until it's done
- **Give a task a goal.** Pick Goal in the + menu or type /goal. Tinihero keeps working by itself, turn after turn, until the AI has checked the goal is met, with no more typing "continue". Works with every brain.
- **A turn limit is always on.** 20 turns by default, anything from 1 to 100. When it runs out the goal pauses, and Resume +10 or +20 carries on.
- **You stay in charge.** A slim bar above the message box shows the goal and "Turn 3 of 20", with Pause, Edit and Stop. Pause lets the current turn finish, Esc stops just this turn, Stop ends the goal. "Ask me first" cards still stop and wait for you.
- **It notices when it is stuck.** If three turns in a row change no files and say the same thing, it pauses and tells you why.
- **Goal reached.** A calm card with the AI's own summary, and a notification. The task monitor, Needs you and the Dynamic Island all show how far along it is.

## Nov 8, 2026 · See several chats at once
- **Split view.** Press ⌘D to open a new chat beside this one, or ⇧⌘D to open one below it. Up to 4 chats at once, each with its own messages and message box, all working at the same time.
- **Drag a chat in.** Drag any chat from the sidebar onto the chat area and drop it on a side to split, or in the middle to replace what is there. Or right-click a chat and choose Open to the side.
- **Move around.** Click a chat to work in it, or press ⌘⌥ and an arrow key. ⌘W closes a split, and the chat stays in your sidebar.
- **Make room.** Drag the line between two chats to resize them. Double-click it to make them even.
- **Comes back with you.** Your split and open chats are still there after you restart Tinihero.
- **Your unsent message stays.** Half-typed a message and switched to another chat? It waits for you, with your files, chips and cursor right where you left them, even after a restart.

## Nov 8, 2026 · Connectors
- **Your Claude Code tools, in Tinihero.** Settings > Connectors lists the tools you already set up for Claude Code, like Figma, GitHub or Blender, and whether each one is working. They are all off until you switch one on.
- **Quick switches.** The + menu in the message box shows how many are on and lets you flip them. A task that is already open keeps what it started with until you pick Restart chat.
- **Your keys stay put.** Tinihero reads your Claude Code setup when a task starts and never saves or shows the keys in it. Claude tasks only for now.

## Nov 8, 2026 · A quicker Dynamic Island
- **It closes as soon as you leave.** The island starts folding within a fraction of a second of your pointer leaving, even if you flick away or go off the edge of the screen. Before, it could wait or stay open.
- **Change your mind mid-close.** Move back while it is folding and it turns around from where it is.
- **A new running sign in the sidebar.** Running tasks now show the same twinkling dots as "Thinking...", in your accent colour, instead of a little sound wave.

## Nov 8, 2026 · Find in a task, and Archive
- **Find in this task (⌘F, Ctrl+F on Windows).** A small bar at the top of the chat searches everything said, including the old part of a long chat, plus code blocks and step names. Enter goes to the next one, Shift+Enter to the previous one, Esc closes it.
- **Archive instead of delete.** Right-click a task and choose Archive. It leaves the sidebar and keeps everything, and you can Undo right away.
- **An Archived page.** It is under More in the sidebar. Search your archived tasks, Restore one exactly as it was, or Delete forever, which asks first.

## Nov 8, 2026 · Tinihero leaves your mouse alone
- **Computer use no longer moves your pointer.** Tinihero presses buttons through the Mac's accessibility system, or sends the click straight to the app, so your own pointer stays where you left it. Tinihero's cursor shows what it is doing.
- **The rare exception.** If an app ignores that kind of click, Tinihero makes a real one and puts your pointer back in the same instant.
- **One more permission click.** Helm Computer changed, so macOS asks you to switch it on again, once. The guide walks you through it.

## Nov 8, 2026 · Talk instead of typing
- **A mic in the message box.** Click it and speak: your words appear as you talk, with a small level meter and a timer. Click again or press Enter to stop, Esc to cancel.
- **Hold Option+Space to talk**, let go to stop (Ctrl+Space on Windows). You can change the keys in Settings > Keyboard shortcuts.
- **Private and free.** It runs on your Mac, with no API key, and your voice is never sent anywhere.
- **It tidies as you go.** "Um" and repeats disappear, "no wait" corrects what you just said, "first, second, third" becomes a numbered list, and you can say "comma", "question mark" or "new line". Say "send it" at the very end to send.
- **Smart formatting** (Mac with Apple Intelligence on): a moment after you stop, Apple's on-device model tidies punctuation and layout. The text is already there, and it only changes if the result is safe.
- **Common word corrections.** Teach Tinihero the names the mic gets wrong in Settings > Dictation.

## Nov 8, 2026 · A better Together page
- **See who you are and if you can connect.** A small card at the top shows your avatar, your name and whether Tinihero can reach the live channel: Online, Offline or Not set up.
- **Your own little character.** Pick one of 12 shapes and 11 colors the first time you open Together, or by clicking your avatar in Settings > Profile. It looks around and blinks, and wobbles when you change it. Friends see it on Together, in the sidebar and in shared chats.
- **They look at you.** Characters turn their face toward your mouse, and the one under it leans in.
- **Sharing is one flow.** Share a project now lets you add a folder right there, puts it on GitHub for you (private), and ends on a code with a Copy invite message button.
- **Codes you can say out loud.** A share code is now short, like HELM-7K2Q-XM9. Your Tinihero hands the project over when a friend types it, so keep Tinihero open while they join. The invite link works even when it is closed.
- **Friends get a welcome.** When someone joins, their character wobbles in and everyone already there turns to look at them.
- **Three steps, one quiet line** under the page title until you share something.
- **Share any project in one click.** Every workspace is listed with what it needs: "On GitHub: you/your-repo", or plainly what is missing. Shared ones show their code, Copy code and Stop sharing.
- **Friends' Tiniheros can join now.** New releases carry the live channel, so a friend's Tinihero is ready without any setup.

## Nov 8, 2026 · Add a project by dropping it in
- **Add a project folder now opens the Add workspace window first.** It is bigger, with a place to drop a folder or a Select folder button.
- **Drag a folder from Finder or Explorer** anywhere on the window. Drop a file by mistake and it tells you.
- **Already added that folder?** Tinihero says so and offers Open it instead of making a copy.

## Nov 7, 2026 · Dynamic Island
- **A Dynamic Island for Tinihero.** Turn it on in Settings > Dynamic Island. A small black pill wraps the notch at the top of your screen (a pill under the top edge on screens without one, and on Windows) and shows what Tinihero is doing: hi, Working, 2 working, Needs you, Done.
- **Hover it** and it grows into a card with your running and just-finished tasks, each with what it is doing right now. Click one to jump to it in Tinihero.
- **Answer from the top of your screen.** When a task needs your OK it opens by itself (no sound): Allow or Deny right there, or Approve a plan. It says "Allowed" so you know it went through.
- Choose Small, Medium or Large, keep a greeting when nothing runs, and show it on every display.
- **Easy to find:** Dynamic Island has its own page in Settings, right under Appearance, with a preview of the pill.
- **Smoother hover:** the card now grows out of the pill in one smooth motion and folds back quicker, without the little jump it had.

## Nov 7, 2026 · Tinihero can use your Mac's apps
- **Ask Tinihero to do something in any app** (Notes, Finder, Mail, TextEdit, your browser) and it does it. It reads the app as a short list of what is on screen instead of looking at a picture, so a click takes milliseconds and it can do a whole row of clicks and typing in one go.
- **It follows the task's access.** With Full access (the default) Tinihero uses any app without asking and only asks before deleting: files, folders, the Trash, and Delete, Remove or Erase in any app. With Ask me first it asks the first time it uses each app and before sending, buying, posting, deleting or touching System Settings. Settings > Computer use can also make Full access ask before sending, posting or buying. Tinihero never types passwords or card numbers, even when asked.
- **Tinihero's own cursor, like Codex's.** While Tinihero works, a small arrow in your accent color with a soft glow under it glides to each place it acts on a gentle curve, turning the way it goes. When it clicks, the glow blooms and fades back. Between steps it waits where it acted, and it fades away when Tinihero is done. It follows your theme and accent. Your own mouse keeps working. Turn it off, or pick Faster, in Settings > Computer use.
- **A soft glow around your screen.** While Tinihero is in control, the edges of every display glow very softly in your accent color, so you can tell it is working. Nothing in the middle changes, clicks go straight through, and Tinihero's own screenshots never include it. Turn it off in Settings > Computer use.
- **A little name tag.** Tinihero's cursor has a small "Tinihero" tag riding next to it, like a teammate's cursor in Figma.
- **No bar at the top.** Like Codex, there is no bar at the top. In the chat, Tinihero's steps show as quiet rows under "Used computer" ("Looked at Notes", "Clicked in Notes"), the current one in the present tense ("Clicking in Notes"). With the Dynamic Island on, it shows that step too, with a **Stop** button.
- **Esc stops it.** Press Esc (or Stop in the chat or on the Dynamic Island) and Tinihero lets go at once. As it goes, its name tag says "✓ Done" or "Stopped", so you know your Mac is yours again.
- **Your files stay safe in the shell too.** Whichever brain you use, deleting anything outside the task's folder now asks first (`rm`, `find -delete`, `git clean`, the Trash), and keystrokes or clicks sent from the shell are refused, so everything Tinihero does on your Mac goes through its visible cursor and Esc.
- **DeepSeek and Claude are quicker at using your Mac.** They read an app once, do the job in one go and stop when it worked, and Claude only takes a screenshot when words can't tell it what it needs.
- **Tinihero stays in your Dock.** After Tinihero used your computer, it no longer disappears from the Dock and ⌘Tab while it is still open.
- **Screenshots only to check.** When Tinihero takes one, it shows as a small card in the chat (click it to see it bigger) and in the task monitor's new Screen section.
- **Set up in 30 seconds.** One button (or the card in a chat) opens System Settings at exactly the right place, with a small Tinihero guide next to it that shows which switch to turn on. It notices the moment you do, moves to the second permission by itself, and brings you back to Tinihero with "All set".
- **Settings > Computer use** has the on/off switch, the two Mac permissions with the Set up button, a Test button (reads the Dock and says how long it took) and the full list of what Tinihero always asks about. macOS lists Tinihero's helper as "Helm Computer"; its permissions stay when Tinihero updates.
- Mac only for now; Windows comes later.

## Nov 7, 2026 · Together, and Roblox games with Tinihero
- **Together.** A new page in the sidebar for projects you build with a friend, each of you with your own Tinihero. Every shared project shows who is in it as little **eggs** (yours has a ring), what their Tinihero is doing right now ("Parker's Tinihero: making the boss slower · 1 min ago"), and whether it is in sync ("Synced 20 s ago"). **Share a project** gives you a code to send; **Join with a code** gets you in. When you both changed the same lines, **Let Tinihero merge** sorts it out.
- **Eggs everywhere you work together:** next to a shared workspace in the sidebar and at the top of its chats. An egg wobbles gently while that person's Tinihero is working, shows a tiny play sign while they play-test, and a friend who arrives hatches in.
- **Roblox games.** A shared Roblox game has its own section: Roblox Studio's state in plain words with one next step (install it, open it, the one Studio setting to switch on, open your game), the last screenshot of your game, a big **Play-test** button that shows the errors, and **Save to GitHub**.
- **Roblox chip.** **New game chat** (or **+ > Roblox game** in the message box) starts a task with a Roblox chip; its side panel shows your game's newest screenshot, the console (errors in red, warnings in amber), Play-test and Undo last turn. Screenshots and console output also show right in the chat.
- **Settings > Roblox:** how many play-test rounds Tinihero may use per request (1 to 10, normally 3).

## Nov 7, 2026 · Work together with a friend
- **Share a project.** Right-click a workspace (or its "...") > **Work together…** gives you a code to send a friend, with a Copy button. They also need to be a collaborator on the GitHub repo; the sheet links straight to that page.
- **Join with a code.** Type **/join** and paste the code (or the whole message it came in). Tinihero reads it as you paste: the project's name, whose it is and the branch show right away, and a typo is caught before anything downloads. **Join** downloads it into Tinihero > Projects and opens a task there.
- **Your code stays in step.** While you are both in, Tinihero saves each finished task to GitHub ("Morgan via Tinihero: make the header sticky") and brings in your friend's changes about every 30 seconds (at once when they just saved). It never force-pushes, never touches other branches and never shares files that look private, like .env.
- **No clashes.** While your friend's Tinihero is editing a file, yours will not edit the same file: it waits or asks you instead. If you both changed the same lines by hand, syncing pauses and **Resolve** starts a task that merges both sides and tells you what it kept.

## Nov 7, 2026 · Select text to copy or ask
- **Select any text in a chat** (an answer, your own message, a code block, a step's details) and a small bar pops up above it with **Copy** and **Ask**.
- **Ask** puts the selected words in your message box as a quote. Add your question and send: the AI sees exactly which part you mean, and your message shows the quote above your words. Ask a few times to quote several parts; each quote has an x to remove it.
- **Copy** copies the words and says Copied. ⌘C still works as always (Ctrl+C on Windows).
- Selected text in a chat is now tinted in your accent color instead of plain gray.

## Nov 7, 2026 · New site gallery, Create with Tinihero
- **New site.** Sites > New site opens a new task with a **Sites** chip in the box and a gallery of 15 ready-made site ideas above it: landing pages, local business sites (a restaurant, a plumber, a yoga studio), portfolios, dashboards, internal tools and games. Hover a card for Preview (the whole page), click it and a detailed brief fills the box. Nothing is sent until you press Send.
- **Create with Tinihero.** Automations has a new button that opens a fill-in sentence: "I want an automation that runs every [day] at [9:00] to [...]". Pick how often and what it does (one of the templates, or describe it yourself); Send turns on when every blank is filled.
- **The chip tells the AI what you want.** With Sites it builds a website, starts it and opens it in the built-in browser; with Automation it proposes the automation for you to check. Your message shows the chip, not the extra instructions. Remove the chip with its x or Backspace.
- **Talk it through.** Making an automation now starts with two choices: talk it through with Tinihero (easiest, the big green **Create with Tinihero** button) or fill in the form yourself. The form has a "Rather talk it through?" link that keeps what you already typed.
- **New site opens instantly.** No more flicker when you click New site or Create with Tinihero: the gallery, its pictures and the chip are there in the first frame.
- **The New automation form always fits** the window: Cancel and Create stay visible, the fields scroll.
- **Tidy sidebar lists.** Recent tasks fills the sidebar down to the bottom and ends with a quiet **Show more**, so nothing is cut off; a workspace shows its newest 5. Each click shows 15 more, **Show less** folds them back. Pinned, running, waiting and unread tasks always stay in view, and Search still finds everything.
- **Instructions by section.** Settings > Instructions now shows your instructions as cards (About you, How Tinihero talks, How Tinihero works, Safety, Anything else) in normal text, still one file underneath. **Create with Tinihero** asks you a few short questions in a chat and suggests new instructions as a card with the changes marked; Save them or edit first.
- **No repeated icons.** Every skill on the Skills page and in the / menu has its own icon now, and so do the template cards, terminal shells and a few menus that had two of the same.

## Nov 7, 2026 · Automation templates, and the AI can suggest automations
- **Templates.** Automations has a Templates tab with 8 ready-made jobs (morning site check, yesterday in git, lead list cleanup, weekly dependency check, weekly SEO basics, uptime and SSL check, space and backups, what did I ship). Each shows what it does and a recommended time; **Use template** opens the form with everything filled in: name, a full step-by-step prompt, schedule, your open workspace and your usual model.
- **Every automation has its own icon**, and no two on the page look the same.
- **A clearer empty form.** "New automation" shows how to write a good job (#Goal, #Context, #Steps, #Done when, #Never) as grey hint text.
- **Ask for an automation in chat.** When you ask the AI for something on a schedule, it shows an automation card instead of setting anything up itself: name, when it runs next, the folder, the model and what it will do. Click **Create automation** (it says Created, with a link to Automations) or **Edit first**.

## Nov 7, 2026 · Final check on Mac and Windows
- **Smaller downloads.** The Windows installer is about half the size (129 MB instead of 234 MB) and the Mac app lost ~100 MB: a packaging mistake had put Tinihero's own source code, notes and screenshots inside the app.
- **Ctrl+Q quits on Windows**, also while a task or a dev server is running (nothing is left behind).
- **Tested on a real Windows PC.** Setup, both brains, Sites, Terminal, Automations (started by Windows' own Task Scheduler), Knowledge, Repo Wiki, the task monitor, web reading and the accent words all pass there.

## Nov 7, 2026 · Snappy switching, accent words
- **Switching is instant now.** Opening another task, a page (Automations, Sites, Knowledge, Skills, Repo Wiki, Profile) or Settings draws in about 30 ms. Pages and Settings settle with one short fade instead of rising in card by card; a task simply appears.
- **Long tasks open fast.** A very long task shows its latest messages first; older ones load as you scroll up (or click "Show earlier messages").
- **Pages are ready before you click.** Tinihero loads them quietly after it starts, so the first open has no blank moment.
- **Accent words.** One key word in a title is drawn in your theme's color: "What should we **build**?", "Give your AI a **library**", "Repo Wiki has not been **generated**", your name and streak on Profile, the Plan pill and the model's name under the box. It follows Forest, Mint, Bee and Parchment, in dark and light.

## Nov 7, 2026 · Task monitor
- **A task monitor.** The checklist button at the top of a task (or ⌘I) opens a panel on the right: what you asked for, the AI's plan as a checklist it ticks off while it works, helpers, commands still running (with a Stop button), the tools it used, every step in plain words with the exact command, the files it changed or made (open, show in Finder, see the changes) and the pages and files it read.
- **Plans.** For a job with several steps the AI now keeps a short plan (3 to 7 items) you can watch. Simple questions get no plan.
- **Where you left off.** Open a task you have not touched for a while and the panel shows two or three lines on where it was left, written once by the task's own brain (Claude uses its cheapest model).
- **Give it a source.** The + next to Sources adds a link or a file; the AI hears about it with your next message.
- **Settings > Task monitor**: fixed on the right or floating over the task, open by default or not, and which parts show.

## Nov 7, 2026 · Calm steps, faster web research, source chips
- **A calm view while it works.** Only the step running now and the last two show. Older steps fold into one quiet line ("+9 earlier steps"); click it to see them all, or "Details" for the full picture.
- **Steps in plain English.** "Checked GitHub (yapfast/yapfast)", "Read the README", "Ran the tests" instead of raw commands. Click a step to see the exact command.
- **Much faster web research.** Questions about a website or a GitHub repo now take one or two lookups instead of dozens of commands. DeepSeek reads a repo's facts, platforms, issues and README in one go; Claude uses its own web tools.
- **Source chips.** Links in an answer show as small chips with the site's icon (the GitHub logo for GitHub), and a "Sources" row under the answer lists every page it used.

## Nov 7, 2026 · Task menu
- **Right-click a task** (or two-finger click, or its "..." on hover, or the "..." next to the open task's title) for a small menu: Rename, Pin to top, Mark as unread, Show in Finder (Explorer on Windows) and Delete, which asks once before anything goes.
- **Pinned tasks stay on top** of Recent tasks and their workspace, with a tiny pin, and stay pinned after a restart.
- **Keyboard:** double-click or F2 renames a task right in the sidebar (Enter saves, Esc cancels), and Delete asks to delete it.

## Nov 7, 2026 · Footer menu, sidebar pages, Skills, Profile
- **One click opens the menu.** Click anywhere on your name at the bottom of the sidebar (not only the little gear) to open the menu: Profile, Settings, Appearance, Skills, Keyboard shortcuts, What's new, Check for updates and About Tinihero.
- **New pages in the sidebar.** Automations, Sites, Knowledge and Skills sit at the bottom of the sidebar. "More" holds Terminal and Repo Wiki, and "Edit sidebar menu" lets you choose which ones show and in what order. ⌘1 to ⌘5 open the first five.
- **A tidy Skills page.** Your skills, your plugins' skills and your commands as small cards you can search and filter, grouped by where they come from. Click one to read what it does, find its file, and switch it on or off. No more wall of switches. "New command" makes a new / command for you.
- **A Profile worth opening.** Your photo or initials on a color you pick, a one-line bio, stats that count up (tasks, active days, streaks, helper runs, files changed, your most-used model) and an activity map of the last year with a hover for every day.
- **Add workspace.** Pick a folder and name it and choose its icon right away: the project's own icon when Tinihero finds one, a colored folder, a line icon or any emoji.
- **Repo Wiki** in More and in every workspace's menu (the wiki itself is on its way).
- **Check for updates** whenever you like, from the menu.
- Leaving Settings is instant now: no more sliding back to the app.

## Nov 7, 2026 · Tinihero for friends, Windows, updates
- **Tinihero for friends, on Windows and Mac.** A first-run setup asks your name, a bit about you and how Tinihero should think: your Claude Code login or an API key (OpenAI, Gemini, DeepSeek, OpenRouter, or your own server).
- **Windows version** with its own installer, Windows buttons and Ctrl shortcuts everywhere.
- **Updates itself.** When a new version is ready, a small card says "Restart to update". Every update is signature-checked first.
- **Settings > Models** with your API keys (saved once, never shown again) and a model picker that only lists what is set up, each with its own logo.
- **Tidier tasks without a folder.** A chat that only talks leaves no folder behind; files go into one folder per day.
- **The new Tinihero logo**, and the Dock icon follows dark mode.

## Nov 7, 2026 · A new look and feel
- **A new look.** Light and dark mode, four color palettes, a serif option, content width, text size, compact mode and reduce motion in Settings > Appearance.
- **A new Settings area.** ⌘, opens them; search finds single settings, not just pages. New pages: Profile and Needs you.
- **New animations**: the thinking dots, the running step ring, rows that fold when a step is done, menus that grow out of their button.
- **Paste or drag screenshots** into the message box.
- **Queue and steer**: keep typing while the AI works. Enter waits for it to finish, ⌘Enter slips your message in now.
- **Silent notifications** and a Dock badge when a task finishes or needs your OK, plus the Needs you inbox.
- **Edit and resend** any message, **Branch** a chat from any reply, **Plan mode** (/plan or ⇧Tab) and **Annotate** a page in the browser to show the AI what you mean.

## Nov 6, 2026 · Helpers, / commands, Settings
- **Helpers**: one task can start helper chats that work in parallel, each in its own copy of your project, with an Apply card for their changes.
- **/ commands**: /compact, /clear, /effort, /plan, /undo, your skills as chips and your own commands from ~/Helm/commands.
- **Model and effort picker** under the message box, and editable **Instructions** every new task starts with.
- **Workspace icons**: right-click a workspace to give it a color, an icon or an emoji.

## Nov 6, 2026 · Undo and the browser
- **A save point before every reply**: see exactly what the AI changed (red and green), and Undo it in one click.
- **Built-in browser** the AI can drive: it opens your site, clicks around and checks its work.
- **"Ask me first"** mode: the AI stops for your OK before it edits or runs anything.

## Nov 6, 2026 · Tinihero is born
- **Tinihero is born.** A desktop app with Claude (on your own Claude Code login) and DeepSeek, a sidebar with your projects and their chats, and a clean chat column.
