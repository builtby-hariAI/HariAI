---
tags: [guide, phone, health]
---

# Send your health numbers from your iPhone to your PC

Once this is set up, your iPhone sends your steps and sleep (and your weight, if you want) to your PC every night at 11 PM. Your PC puts them into that day's note. You only build the Shortcut once.

## What you need first
- Your iPhone is paired with the PC app. (On the PC: open PC Manager > Settings > Pair phone, then scan the code with your iPhone camera.)
- Your PC network is set to **Private**. (Settings > Network & internet > your connection > Network profile type: Private.)
- You are on your home Wi-Fi when it runs. It only works at home.

## Part 1: Get your address and key from the PC
1. On the PC, open PC Manager and go to the phone page.
2. Go to the **Log today** tab, find the card called **Health Shortcut**, and tap **Make Shortcut key**. Once you have a key, that button says **Make a new key (old one stops)**.
3. You will see two things, each with a Copy button:
   - An address that looks like `http://192.168.x.x:48778/api/health/push`
   - A key that starts with `hk_`
4. Copy both into a note on your iPhone so you can paste them in Part 2.

The key works like a password. If you tap **Make a new key (old one stops)** later, you get a new key and the old one stops working. You would then need to update the Shortcut.

## Part 2: Build the Shortcut on your iPhone
Open the **Shortcuts** app, tap **+** to make a new shortcut, and name it **Health push**.

### Step 1: Steps
1. Tap **Add Action** and search for **Find Health Samples**.
2. Set it to **Steps**, for **today**.
3. Add the action **Calculate Statistics** and set it to **Sum**.

### Step 2: Sleep
1. Add **Find Health Samples** again and set it to **Sleep Analysis**.
2. Set **Value** to **is Asleep**. (If you don't see that, use **is not In Bed**.)
3. Set the start date to the **last 18 hours**.
4. Add **Calculate Statistics** and set it to **Sum** of the duration. If you can pick hours, pick hours. If you can't, add **Get Details of Health Sample** and choose **Duration**, then add the numbers up.

### Step 3: Weight (optional, skip if you don't want it)
1. Add **Find Health Samples** and set it to **Weight**.
2. Sort by latest first and set the limit to **1**.
3. Use that number as your weight in Step 4.

### Step 4: Send it to the PC
1. Add the action **Get Contents of URL**.
2. Paste the **address** from the card into the URL box.
3. Set **Method** to **POST**.
4. Under **Headers**, add one header:
   - Name: `X-HG-Health-Key`
   - Value: your `hk_` key
5. Set **Request Body** to **JSON**, and add these fields:
   - `steps`: the Sum from Step 1 (Number)
   - `sleep_hours`: the sleep total from Step 2 (Number)
   - `weight_lb`: your weight from Step 3 (Number). You can use `weight_kg` instead if you prefer kilograms. If you skipped weight, leave this field out.
   - Numbers can also be text, like `8,421`. The PC reads those fine.
6. Add **Get Dictionary Value**, set the key to `message`, then add **Show Result**. The PC sends back a short reply, and this step shows it.

Tip: the nightly run should stay quiet. The reply only pops up when you tap **Health push** yourself, which is how you check it worked. Do not turn on any notification for this action.

## Part 3: Make it run every night
1. Open **Shortcuts**, tap the **Automation** tab, then tap **+** and choose **New Automation**.
2. Choose **Time of Day**.
3. Set the time to **11:00 PM** and set it to repeat **Daily**.
4. Choose **Run Immediately** so it does not ask you first.
5. Choose the **Health push** shortcut.
6. Turn **off** the option to notify when it runs.
7. Tap **Done**.

## If you miss a night
If you are away from home at 11 PM, nothing is lost. Run **Health push** the next day when you are back on your home Wi-Fi.

If you want a missed day filed under its own date, add one more field to the JSON body: `date` (Text), written as `YYYY-MM-DD`, for example `2026-11-29`. It can go back up to 7 days, but not into the future.

## Check that it worked
- Tap **Health push** once by hand. The reply should say **Saved for** the date and the numbers, like **Saved for 2026-11-30: 8421 steps, 7.4 h sleep, 180 lb.**
- Within about a minute, the numbers show up in that day's note on the PC (Life).
- It never overwrites a number you typed yourself.
- If sleep is sent twice for the same day, the bigger number is kept.
- Steps from your iPhone and Apple Watch are counted once, because the Health app already removes the double counting.

## How to stop it
- Delete the automation in **Shortcuts > Automation**.
- Or tap **Make a new key (old one stops)** on the PC. The old key stops working.
- Or use **Forget phones** on the PC. This also clears the Shortcut key and turns it off.

## If the numbers don't arrive
- Check that you are on your home Wi-Fi.
- Check that your PC network is still **Private**.
- Check that your iPhone is still paired with the PC app.
