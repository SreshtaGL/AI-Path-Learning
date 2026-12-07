# AI Engineering Tracker

A live board for a 28-day AI engineering plan (7 Dec 2026 to 3 Jan 2027): two Udemy courses plus two portfolio projects.

- **Anyone with the link** sees current progress, what I'm working on right now, and how many applications and interviews I've done. The page re-checks for updates every minute.
- **Only I can edit.** Edits are committed to `progress.json` in this repo through the GitHub API.

## Files

| File | What it holds |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The site |
| `plan.json` | The 28-day plan: course lessons, build tasks, links |
| `progress.json` | Progress: ticked tasks, "working on now", counters, notes |

## Editing from a new device

1. Open the site and choose **Edit**.
2. Create a fine-grained token: GitHub → Settings → Developer settings → Fine-grained tokens.
   - Repository access: only this repository.
   - Permissions: **Contents → Read and write**.
3. Paste the token and the repo name (`owner/name`). The token is kept only in that browser and is never committed.

Every change is also cached in the browser, so a refresh never loses it, even if publishing fails. The status pill at the top shows whether the latest change is published.

## Changing the plan

Edit `plan.json` and commit. Progress is stored by task id (`d5-b3` = day 5, build task 3), so keep ids stable when you reword a task.
