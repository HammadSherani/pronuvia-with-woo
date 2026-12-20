# Practitioner sign-up data for Speed to Lead

A read-only link that gives your CRM each practitioner's contact details and the three sign-up checkbox answers. It cannot change anything on the site.

## Request

```
GET https://YOUR-SITE/api/speed-to-lead/practitioners
Authorization: Bearer YOUR-KEY
```

Replace `YOUR-SITE` with the site address. The key is sent to you separately. Keep it private, call the link only from your server or CRM, and never put the key in the web address.

## Options

Add these to the end of the link. All are optional.

| Option | What it does |
|---|---|
| `since` | Only practitioners who signed up on or after this date |
| `updatedSince` | Only practitioners added or changed on or after this date, for example after an approval |
| `limit` | How many per page, 1 to 200 (normally 100) |
| `cursor` | The next page: send the `nextCursor` value from the previous answer, with the same other options |

Dates look like `2026-12-20` or `2026-12-20T15:00:00Z`. All times are in UTC.

Example: `/api/speed-to-lead/practitioners?updatedSince=2026-12-20T15:00:00Z&limit=50`

## Answer

```json
{
  "data": [
    {
      "id": "6765a1b2c3d4e5f6a7b8c9d0",
      "firstName": "Jane",
      "lastName": "Sample",
      "email": "jane@example.com",
      "phone": "+13105550100",
      "mobilePhone": null,
      "status": "PENDING",
      "signedUpAt": "2026-12-20T15:04:05.000Z",
      "updatedAt": "2026-12-20T15:04:05.000Z",
      "consents": {
        "professional": true,
        "accountMessages": true,
        "marketing": false,
        "answeredAt": "2026-12-20T15:04:05.000Z"
      }
    }
  ],
  "nextCursor": null
}
```

- `status` is `PENDING`, `APPROVED` or `REJECTED`.
- `professional` is the first checkbox (licensed professional, Practitioner Terms), `accountMessages` the second and `marketing` the third.
- `true` means checked and `false` means not checked. `null` means the person was never asked: they signed up before the checkboxes existed, or our team added the account. **Do not treat `null` as consent.**
- The answers are the ones given at sign-up. A later opt-out, such as a STOP reply, is not included here, so keep following the opt-outs in your CRM.
- `nextCursor` is `null` on the last page.

## Staying up to date

1. Load everyone once, following `nextCursor` until it is `null`.
2. After that, call with `updatedSince` set to the time your last successful check started.
3. Match records by `id`, because the same person can appear again after a change.

## Errors

| Code | Meaning |
|---|---|
| 400 | An option is written wrong. The message says which one. |
| 401 | The key is missing or wrong. |
| 405 | Only reading (GET) is allowed. |
| 500 | Temporary problem. Try again in a minute. |
