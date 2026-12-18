# API Specification

Version: 1.0

Base URL

/api/v1

Content-Type

application/json

Authentication

Bearer JWT

All authenticated endpoints require a valid JWT access token.

---

# Standard Response Format

Success

{
  "data": {},
  "message": null
}

Error

{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Confidence values must be unique.",
    "details": []
  }
}

---

# Authentication

## GET /auth/google/login

Description

Redirects the user to Google OAuth.

Authentication

None

Response

302 Redirect

---

## GET /auth/google/callback

Description

Handles the Google OAuth callback.

Authentication

None

Response

303 Redirect

Returns

- Redirects to the configured frontend `APP_URL`.
- Sets an httpOnly refresh-token cookie on the API origin.

Errors

- `401 UNAUTHORIZED` if Google OAuth is unavailable, times out, or returns a provider error.

The SPA exchanges the refresh cookie for an in-memory access token through
`POST /auth/refresh`, then loads the current user through `GET /auth/me`.

## GET /bootstrap

Returns the authenticated user, the active league when the user is a member, the
current week, and explicit membership state.

Authentication

Required

The `membership.status` value is one of `no_league`, `not_member`, or `member`.
Members also receive their role (`member` or `owner`). A non-member receives no
league metadata and should use the shared league passcode to join.

---

## POST /auth/logout

Description

Invalidates the refresh token.

Authentication

Required

Response

204 No Content

---

## GET /auth/me

Returns the currently authenticated user.

Authentication

Required

Response

{
  "data": {
    "id": "...",
    "displayName": "...",
    "email": "...",
    "avatarUrl": "..."
  }
}

---

# League

## GET /league

Returns league information.

Authentication

Required

Returns

League name

Current season

Number of members

Commissioner

Invite code

---

## GET /league/members

Returns all league members.

Authentication

Commissioner only.

Sorted alphabetically.

Each member includes their display name, Google email, role, avatar, and join date.

---

## PATCH /league/members/{user_id}

Updates a league member.

Authentication

Commissioner only. A member can be promoted to `owner` here; owners are the
commissioners used by all commissioner-only routes.

Request fields

```json
{
  "displayName": "New display name",
  "role": "member"
}
```

`displayName` and `role` are optional, but at least one must be provided. The
Google email is read-only. Multiple commissioner (`owner`) members are allowed.

---

## GET /league/payments?week={week_number}

Returns payment status for every member for the requested week. A missing
payment record is returned as `isPaid: false`.

Authentication

Commissioner only.

Each member includes `userId`, `displayName`, `email`, `role`, `isPaid`,
`markedAt`, and `voidedPickCount`.

---

## PATCH /league/payments/{user_id}

Creates or updates one member's payment status for a week.

Authentication

Commissioner only.

Request body

```json
{
  "week": 1,
  "isPaid": true
}
```

---

## POST /league/payments/void-unpaid

Marks all unvoided picks belonging to unpaid members as void for the requested
week and refreshes the derived scoring rows. Voids are retained across later
score-sync runs.

Authentication

Commissioner only.

Request body

```json
{
  "week": 1
}
```

The response reports `voidedPickCount` and `affectedMemberCount`.

For a playoff week, payment is the one playoff buy-in recorded on the Wild Card week,
and voiding an unpaid member voids all of their playoff picks.

---

## POST /league/invite

Creates an invite.

Authentication

Commissioner only.

Request

{
  "email": "friend@email.com"
}

Returns

Invite created.

---

## POST /league/join

Join using invite token.

Request

{
  "token": "abc123"
}

Invite-token joins remain bound to the invited email, single-use, and expiry-checked.

---

## POST /league/join-with-code

Joins the active league using its shared passcode.

Authentication

Required

Request

```json
{
  "code": "league-passcode"
}
```

Any authenticated user with the correct shared passcode may join. The passcode is
not bound to an email address.

---

# Weeks

## GET /weeks/current

Returns current NFL week.

Authentication

Required

Returns

Week number

Status

Start date

End date

---

## GET /weeks

Returns every week.

Used for historical standings.

---

# Games

## GET /games/current

Returns current week's games.

Ordered by kickoff.

Example

{
  "data": [
    {
      "id": "...",
      "awayTeam": "CHI",
      "homeTeam": "GB",
      "kickoff": "...",
      "status": "SCHEDULED",
      "venueName": "Lambeau Field",
      "venueLocation": "Green Bay, WI",
      "spreadTeam": "GB",
      "spread": -3.5
    }
  ]
}

---

## GET /games/{id}

Returns game details, including venue and favorite-side spread when supplied by the schedule/odds
feed. `venueName`, `venueLocation`, `spreadTeam`, and `spread` may be null when the source does not
provide those values.

Including

Current score

Status

Winning team

Kickoff

---

# Picks

## GET /picks/current

Returns authenticated user's picks.

Authentication

Required

---

## POST /picks

Creates or updates all picks for the week.

Request

{
  "week": 4,
  "picks": [
    {
      "gameId": "...",
      "team": "GB",
      "confidence": 16
    }
  ]
}

Validation

Confidence values unique.

No duplicate games.

Game not locked.

Selected team must be playing.

Playoff rounds (weeks 19 to 22: Wild Card, Divisional, Conference Championships,
Super Bowl) take values from 1 to 13, and each value can be used once across all
four rounds. A member who missed an earlier round, or whose playoff picks were
voided after a round locked, is out of the playoff pool and can't save picks.

Response

200

---

## GET /picks/history

Returns the authenticated user's historical picks for completed weeks in the active league season.

Each pick includes matchup, selected team, confidence value, game status, winning team or tie,
points earned, and an outcome of `correct`, `incorrect`, or `unscored`.

No user or member filter is accepted. The authenticated user is always the data scope.

---

# Leaderboard

## GET /leaderboard/pick-breakdown

Returns the completed-week pick breakdown for the active league.

Each week contains one row per game. A game row includes both matchup teams, the median confidence
points across distinct league-member picks, and each team's distinct user pick count. Games with no
submitted picks are still returned with a null median and zero counts. The frontend derives each
team's percentage from those counts and colors the bar with the team's established palette.

Example game row:

{
  "gameId": "...",
  "awayTeam": "CHI",
  "homeTeam": "GB",
  "medianConfidence": 4.5,
  "teamCounts": [
    {"team": "CHI", "userCount": 6},
    {"team": "GB", "userCount": 2}
  ]
}

## GET /leaderboard/week

Current weekly standings.

Returns

Rank

User

Points

Correct Picks

---

## GET /leaderboard/season

Season standings.

Returns

Rank

Total Points

Weekly Wins

Average Points

Counts regular season weeks (1 to 18) only.

---

## GET /leaderboard/playoffs

The playoff pool: one result across the four playoff rounds (13 games, values 1 to 13
each used once). 404 until the Wild Card round's games are imported.

Returns the rounds and their status, the entry count (members with a Wild Card entry),
the pot and its prize split (one $10 buy-in for the playoffs), and the standings once
the Wild Card round locks. Eligible members are ranked by points, then correct picks,
then the lowest missed value, then the Super Bowl guess. Members who missed a round or
had picks voided are listed after them with no rank and the reason. Payouts show once
the Super Bowl round is complete. A round has no winner of its own.

---

# Profile

## GET /profile

Returns the authenticated user's profile view and completed-week pick history.

It does not expose another member's picks or per-member trend statistics.

---

# Notifications

## GET /notifications/preferences

Returns reminder settings.

---

## PATCH /notifications/preferences

Update reminder preferences.

Request

{
  "emailEnabled": true,
  "thursdayReminder": true,
  "sundayReminder": true,
  "kickoffReminder": true
}

---

# Health

## GET /health

Returns

{
  "status": "healthy"
}

No authentication.

Used by Fly.io.

---

# Validation Rules

Google account required.

Invite required.

One pick per game.

Confidence values unique.

Confidence values

1...

Number of games that week.

Cannot edit locked games.

Cannot submit after kickoff.

Cannot pick both teams.

Cannot pick teams not playing.

---

# Status Codes

200

Success

201

Created

204

Deleted

400

Validation

401

Unauthorized

403

Forbidden

404

Not Found

409

Conflict

422

Invalid Input

429

Rate Limited

500

Unexpected Error

---

# Rate Limits

Authenticated

300 requests/hour

Unauthenticated

30 requests/hour

Health endpoint

Unlimited

---

# Pagination

All future collection endpoints use:

?page=1

&pageSize=25

Response

{
  "data": [],
  "pagination": {
    "page": 1,
    "pageSize": 25,
    "total": 150
  }
}

---

# Versioning

Every endpoint begins with

/api/v1

Future breaking changes create

/api/v2

Never break existing clients.

---

# OpenAPI

FastAPI should automatically generate

/swagger

and

/redoc

Every endpoint must include

Description

Request model

Response model

Status codes

Example payloads
