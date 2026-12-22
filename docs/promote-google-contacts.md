# Promote Google Contacts to People

Procedure for the job that moves contacts you have sorted in the Notion **Google Contacts** list into **People** (Work CRM).
It is written so Claude can run it as a scheduled task or on request. Nothing is copied until you set **Move To** on a row.

Google Contacts data source: `collection://43ce528f-adf8-81ef-a5c4-000bdbcb2793`
People data source: `collection://bb718e1d-2a19-4db1-a94c-08ccca6c6bff`

## Which rows

Rows where **Move To** is Work, Personal or Both and **Copied** is not ticked. Skip and To sort rows are never touched.

## For each row

1. **Find the person in People** (first match wins): same email (also **Other Emails**), same phone digits (also **Other Phones**), same LinkedIn, then the same name ignoring accents and word order. If two people could match, do not copy: leave the row alone and list it in the report.
2. **Space** = the row's Move To (Work, Personal or Both).
   - Existing person: set Space only when it is empty. A different Space is left alone and reported. (Work to Both is the one change worth suggesting, never made silently.)
   - New person: set it.
3. **Existing person**: fill empty fields only (Email, Phone, Role, LinkedIn, Location, Birthday, Company). Never overwrite. Set **Matched Person** on the row and tick **In Work CRM** on the row when the person was already there.
4. **New person**: create a People page with Name, Email, Phone, Role (Job Title), LinkedIn, Location, Birthday and Company. Leave Tier, Contact Type and Target Status empty. Do not tick Needs review (you already sorted them). Put the labels, the Google labels and the photo link in the page body under **From Google Contacts**, as on the nine already copied. Set **Matched Person** on the row.
   - **Company**: only for Work and Both. Reuse an existing company page, create one with Industry Other only if none exists. For Personal, keep the company as text in the body and create no company page.
5. **Location**: Google exports repeat values like `London ::: London ::: London` and `:::  :::`. Take the first non-empty part and join City and Country.
6. Tick **Copied** on the row.

## Email and cadence

Nothing extra is needed: the daily email logging works from People rows that have an Email. After a copy, mention how many new people have an email so you can check that task also covers Personal and Both.

## Report

One short list: copied (new / updated), ambiguous and left alone, Space conflicts, and the number still To sort.
