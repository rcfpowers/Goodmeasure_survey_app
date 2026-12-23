# Good Measure venue surveys

The staff, customer and owner surveys for the Founding thirty pilot. The survey pages are a static site for GitHub Pages; answers go to a Google Sheet through a small Google Apps Script.

```
venue-surveys/
├── index.html          the survey app (one page; the link decides which survey)
├── qr.html             makes printable QR codes for guest links
├── upload.html         lets a venue's team send files (see "Venue uploads")
├── css/style.css
├── js/config.js        settings for this deployment: edit before publishing
├── js/app.js           renders the surveys and sends answers
├── js/qr.js
├── js/upload.js        the upload page
├── surveys/            the questions: staff.json, customer.json, owner.json
├── apps-script/Code.gs the Google Sheets back end (not used by the website itself)
└── apps-script-uploads/ the separate back end for uploads: Code.gs and appsscript.json
```

## How it works

1. Each venue gets five links, each carrying a random code (`?t=…`): staff, owner, and guest links for QR code, entry invite and exit invite. The code tells the Sheet which venue, survey and channel an answer belongs to, so no one types a venue name.
2. The page asks the Apps Script what the code is for, loads that survey's questions and shows them a section at a time.
3. Answers are sent to the Apps Script, which checks the code is live and writes one row per person to `Staff responses`, `Customer responses` or `Owner responses`. Columns are added automatically, named by question ID (for example `SM1`, `S8`, `O4_ft`, `O5_source`).
   - Answers are saved as people go: each time someone changes page or leaves the page, their answers so far are sent and their row is updated. A random `rid` made on their device keeps it to one row per person.
   - `status` is `partial` until they press Send, then `complete`. A late partial save never overwrites a complete row. Rows saved before this change have a blank `status`; treat those as complete.
   - Decide per measure whether to use partial rows. Usually: use them for the questions they answered, and count only `complete` rows as responses.
4. Guest follow-up sign-ups and the people owners name go to a separate `Contacts` sheet, never next to the answers. You can point this at a separate, more restricted spreadsheet (see Settings).

5. Each visit also sends small progress records to a `Progress` sheet: one row when someone opens the survey (step 0), one for each part they reach (steps 1 to n), and one when they send it (the last step, named `Sent`). These carry a random visit ID, the part reached and active seconds so far, never answers. Each response row also gets `time_total` and `time_p1`, `time_p2`… columns: active seconds overall and on each part. Time with the page hidden doesn't count.

The staff survey's "About you" page has its own consent tick box. Its questions stay hidden until the box is ticked, and nothing on that page is kept or sent without it; unticking clears those answers. The rest of the survey works normally either way. Each staff response carries `consent` (`Yes` or `No`), and the Sheet drops the About you answers (A5 to A8) from any response without `consent = Yes`. To gate another page, add a `consent` block (`note`, `label`) to that section in the survey's JSON file, and list its question IDs under `CONSENT_FIELDS` in `Code.gs`.

The owner survey saves on the owner's device as they go, so they can close it and come back on the same link and device. Staff and customer surveys keep nothing on the device.

## Try it locally (demo mode)

With `endpoint` empty in `js/config.js`, the app runs in demo mode: nothing is sent, and you can open surveys directly.

```bash
cd venue-surveys && python3 -m http.server 8000
```

Then open:

- http://localhost:8000/?s=staff&v=Demo%20Venue
- http://localhost:8000/?s=customer&v=Demo%20Venue&c=entry
- http://localhost:8000/?s=owner&v=Demo%20Venue
- Add `&view=all` to see every question on one page.

## Set up the Google Sheet

Use a Good Measure business Google account, not a personal Gmail, so the data sits under Good Measure's admin controls and two-step sign-in.

1. Create a new Google Sheet, for example "Venue surveys – responses". Share it only with named assessors.
2. Open **Extensions → Apps Script**, delete the sample code, paste in `apps-script/Code.gs` and save.
3. Run the `setup` function once (choose it from the function list, press Run, and allow the permissions it asks for). This creates the Settings, Venues, Links, response and Contacts sheets.
4. Click **Deploy → New deployment**, choose **Web app**, set **Execute as: Me** and **Who has access: Anyone**, then deploy. Copy the web app URL (it ends in `/exec`).
   - "Anyone" is needed because staff and guests answer without signing in. If the option is missing, your Google Workspace admin may need to allow it.
5. Paste the URL into `endpoint` in `js/config.js`, and fill in `privateContact` and `deleteBy`.

When you change `Code.gs` later, paste in the new version, save, run `setup` again (it only adds sheets that are missing), then use **Deploy → Manage deployments → Edit → New version** so the URL stays the same.

## Reading drop-off and timings

- **Where people stop:** on the `Progress` sheet, insert a pivot table with `step_name` (or `step`) as rows, filtered by `venue_code` and `survey`, and **COUNTUNIQUE of visit_id** as values. The count at each step is how many visits got that far; the biggest fall between two steps is where people give up.
- **Opened but never started:** visits at step 0 minus visits at step 1.
- **Rushed answers:** in the response sheets, sort by `time_total` or a part's `time_p…`. Answers given much faster than reading speed allows (for example under a minute for the staff survey) are worth checking for the same answer picked every time.
- The owner survey can be finished over several sittings; its times cover only the sitting in which it was sent.

## Publish on GitHub Pages

1. Create a repository (for example `venue-surveys`) under a Good Measure GitHub account and upload the contents of this folder.
2. In the repository, go to **Settings → Pages**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and save.
3. The site appears at `https://<account>.github.io/venue-surveys/` within a minute or two.
4. Put that address in `base_url` on the Sheet's Settings tab.

GitHub Pages is free for public repositories. This code holds no secrets, so it can be public; never commit responses or exported data to the repository.

## Add a venue and its links

1. On the **Venues** sheet, add a row: a short code (for example `COMPTON`), the venue name as guests should see it, and `TRUE` in `open`.
2. Select that row, then choose **Good Measure → Create links for selected venue**. Five links appear on the **Links** sheet.
3. Send the staff link to the venue to share with everyone who works there, and the owner link to the owner only (treat it like a password).
4. For guests, open `qr.html` on the live site, paste the `qr` link and print the card. Use the `entry` and `exit` links on a tablet when inviting guests in person; after each guest finishes, the page offers to start again for the next one.

A link works only while all three of these are ticked or `TRUE`:

- `surveys_live` on the **Settings** sheet: the master switch for every link. Untick it to close everything at once, and tick it to reopen.
- `open` for the venue on the **Venues** sheet.
- `active` for the link on the **Links** sheet.

A closed link shows "This survey is closed" and the Sheet refuses anything sent from it.

### Choosing how many staff surveys

Each link has a `max_uses` cell on the **Links** sheet, and `uses` counts the finished responses sent with it (from this version on; partial saves don't count). A blank `max_uses` means no limit. Once `uses` reaches `max_uses`, the link shows "This link has been used" and the Sheet refuses anything else sent from it. Raise or clear the number to reopen it.

There are two ways to set the number of staff responses:

- **One link per person.** Select the venue row and choose **Good Measure → Create single-use staff links for selected venue…**, then enter how many (1 to 200). Each link closes after one finished survey, so nobody can answer twice. Give one link to each person and don't record who got which, so answers stay anonymous.
- **One shared link with a cap.** Put a number in the shared staff link's `max_uses` cell, for example `7`. It closes after seven finished surveys, whoever sends them.

## Venue uploads

`upload.html` lets anyone on a venue's team send files with one link and no account. Files go into that venue's folder in Google Drive. The link can only send: nothing in the page or its back end lists, opens or returns a file.

Uploads have their own spreadsheet and Apps Script, apart from the surveys. The survey script can reach spreadsheets but no other Drive files, and the uploads script can only reach files and folders it made itself.

### Set it up (once)

Use a Good Measure Workspace account, not a personal Gmail.

1. Create a new Google Sheet, for example "Venue uploads – log". Share it only with named assessors: anyone who can open it can see the links.
2. Open **Extensions → Apps Script**. Replace the sample code with `apps-script-uploads/Code.gs`.
3. Open **Project Settings** (the cog), tick **Show "appsscript.json" manifest file in editor**, go back to the editor and replace that file with `apps-script-uploads/appsscript.json`. Do this before running anything: it is what limits the script's access to Drive. Save both files.
4. Run `setup` once and allow the permissions. Google should ask for **only the specific Drive files you use with this app**. If it asks to see all of your Drive files, stop and check step 3.
5. In Drive, move the new **Venue uploads** folder from My Drive into a shared drive whose members are only named assessors.
6. On the **Settings** sheet, set `base_url` (where these pages are published, ending in `/`) and `delete_by`.
7. **Deploy → New deployment → Web app**, **Execute as: Me**, **Who has access: Anyone**. Put the `/exec` URL in `uploadEndpoint` in `js/config.js` and publish the site.
8. Test it: make a link for a test venue, send a small PDF and one close to 10 MB, and check both arrive in the shared drive and open properly.

### Make a venue's link

1. On **Venues**, add the code (use the same one as in the surveys), name and `contact_email` (up to five addresses, separated by commas). Tick `open`, and tick `letter_signed` once both sides have signed the data letter and the data sharing agreement (files can include names). Uploads stay closed until it's ticked.
2. Select the row and choose **Good Measure → Create upload link for selected venue…**, then enter how many days it stays open (1 to 60). Making a new link closes the venue's earlier one.
3. Send the link to the venue's contact, who can share it with whoever holds the files.

The list of things venues can send is on the **Records** sheet: booking data, Google Business Profile figures and reviews, old menus, and **Other**. Anyone who picks Other (the row whose `key` is `other`) has to give a title, which goes in the saved file's name and on **Uploads**. Edit the list there to change what the page asks for; no redeploy is needed. Payroll, individual rotas and incident logs are still looked at on screen.

### What protects it

- Each link carries a random 64-character code after a `#`, so browsers never send it to the web host. It works for one venue, expires, and accepts a set number of files (`max_files_per_link`, 60 to start).
- To close uploads, untick `active` for one link, `open` for a venue, or `uploads_live` for everything. A blank or missing value counts as closed.
- PDF, .docx, .xlsx, CSV and photos only, up to 10 MB each. The script checks a file's contents as well as its name, and turns away common macro files.
- The venue's contacts are emailed when files start arriving (at most once every 15 minutes), so they notice anything unexpected.
- **Uploads** logs every file. Venues aren't asked to remove names, and the page tells them we will. Tick `checked` once names and contact details have been removed and the original deleted.

### What it can't do

- It can't tell who sent a file. Anyone with the link can send one, including the wrong one.
- It doesn't virus-scan. Preview files in Drive before downloading them, and don't open anything unexpected.
- Whoever controls this website could change where files go. Keep two-step sign-in on for the GitHub account that publishes it, and for the Google account that owns the script.
- Deleting is manual: move files to the trash, then empty the shared drive's trash. Clear the matching `original_name`, `record` and `saved_name` cells on **Uploads** too if they hold anything personal, as file names and titles can contain people's names.

## Privacy notes

- Staff and customer answers carry no names, emails or IP addresses. Free-text answers can still identify people, so review them before sharing anything.
- Google doesn't guarantee that Sheets data stays in the UK except on Enterprise plans. Say so in the privacy notice and data sharing agreement.
- Progress records and timings hold no answers or identifiers. The visit ID is random, made fresh for each visit and not stored on the device. Mention in the privacy notice that the survey records which parts are reached and how long they take.
- Answers that start with `=`, `+`, `-` or `@` are stored as plain text so they can't run as spreadsheet formulas.
- Delete individual answers by the deletion date you set in `deleteBy`.
- The opening screen tells people their answers are sent at each page change. Say the same in the privacy notice and data letter: answers from people who don't finish are kept.
- The staff survey asks for ethnicity, which is special category data under UK GDPR. The About you consent tick box is the legal basis for collecting it, so keep its wording in step with the privacy notice and the data letter, and record the ethnicity question in a data protection impact assessment.

## Not built yet

- A summary tab that turns answers into each measure's figures and hides groups under five.
- The guest follow-up form (F1 to F8) sent at 30 and 90 days.
