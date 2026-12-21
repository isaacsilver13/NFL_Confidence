"""The end-of-season wrapped email: one member's recap, rendered as HTML.

Every value that came from the database is escaped before it joins the HTML.
"""

from html import escape

from app.schemas.wrapped import WrappedRead

NAVY = "#0B1F3A"
CREAM = "#F4F1EA"
GOLD = "#F2C230"


def _ordinal(value: int) -> str:
    if 11 <= value % 100 <= 13:
        return f"{value}th"
    return f"{value}{ {1: 'st', 2: 'nd', 3: 'rd'}.get(value % 10, 'th') }"


def _row(label: str, value: str) -> str:
    return (
        "<tr>"
        f'<td style="padding:8px 0;border-top:1px solid #d9d4c7;color:{NAVY}">{escape(label)}</td>'
        f'<td style="padding:8px 0;border-top:1px solid #d9d4c7;color:{NAVY};'
        f'text-align:right;font-weight:800">{escape(value)}</td>'
        "</tr>"
    )


def render_wrapped_email(
    wrapped: WrappedRead, *, league_name: str, app_url: str
) -> tuple[str, str]:
    """Subject and HTML body for one member's season wrapped email."""
    first_name = wrapped.member_name.split(" ")[0] or wrapped.member_name
    subject = f"{first_name}, your {wrapped.season} {league_name} season, wrapped"
    # Only good news goes in: a standing in the top half, a winning record, a positive margin.
    rows = [("Points", f"{wrapped.total_points:,}")]
    if wrapped.season_rank and wrapped.season_rank <= -(-wrapped.member_count // 2):
        rows.append(("Standing", f"{_ordinal(wrapped.season_rank)} of {wrapped.member_count}"))
    if wrapped.correct_picks > wrapped.incorrect_picks:
        rows.append(("Record", f"{wrapped.correct_picks}-{wrapped.incorrect_picks}"))
    if wrapped.margin_score_total > 0:
        rows.append(("Margin score", f"{wrapped.margin_score_total:+,}"))
    if wrapped.best_week:
        rows.append(
            ("Best week", f"Week {wrapped.best_week.week_number}, {wrapped.best_week.points} pts")
        )
    if wrapped.most_picked_team:
        rows.append(("Ride or die", wrapped.most_picked_team.team))
    if wrapped.profit:
        rows.append(("Weekly pot profit", f"+${wrapped.profit.net_cents / 100:,.2f}"))
    unique = wrapped.unique_stats[0] if wrapped.unique_stats else None
    unique_html = (
        f'<div style="background:{GOLD};color:{NAVY};border-radius:16px;padding:16px;'
        'margin:16px 0">'
        '<p style="margin:0;font-size:12px;font-weight:800;text-transform:uppercase">Only you</p>'
        f'<p style="margin:4px 0 0;font-size:20px;font-weight:800">{escape(unique.headline)}</p>'
        f'<p style="margin:4px 0 0;font-size:14px">{escape(unique.detail)}</p>'
        "</div>"
        if unique
        else ""
    )
    highlights_html = ""
    if wrapped.highlights:
        items = "".join(
            f'<li style="margin:4px 0">{escape(h.title)}: <strong>{escape(h.value)}</strong> '
            f"(pool average {escape(h.pool_value)})</li>"
            for h in wrapped.highlights[:3]
        )
        highlights_html = (
            f'<p style="margin:16px 0 0;color:{NAVY};font-size:14px;font-weight:800">'
            "Where you beat the pool</p>"
            f'<ul style="margin:4px 0 0;padding-left:18px;color:{NAVY};font-size:14px">'
            f"{items}</ul>"
        )
    link = escape(f"{app_url.rstrip('/')}/wrapped", quote=True)
    html = (
        f'<div style="background:{NAVY};padding:24px;font-family:Arial,sans-serif">'
        f'<div style="max-width:480px;margin:0 auto;background:{CREAM};border-radius:20px;'
        'padding:24px">'
        f'<p style="margin:0;color:{NAVY};font-size:12px;font-weight:800;'
        f'text-transform:uppercase">{escape(league_name)} · {wrapped.season} season wrapped</p>'
        f'<h1 style="margin:8px 0 0;color:{NAVY};font-size:28px">{escape(first_name)}, '
        "here's how your season went.</h1>"
        f'<p style="margin:16px 0 0;color:{NAVY};font-size:14px">Your pick\'em personality</p>'
        f'<p style="margin:2px 0 0;color:{NAVY};font-size:24px;font-weight:800">'
        f"{escape(wrapped.persona.title)}</p>"
        f'<p style="margin:2px 0 12px;color:{NAVY};font-size:14px">'
        f"{escape(wrapped.persona.reason)}</p>"
        f'<table style="width:100%;border-collapse:collapse;font-size:15px">'
        f"{''.join(_row(label, value) for label, value in rows)}</table>"
        f"{highlights_html}"
        f"{unique_html}"
        f'<p style="margin:20px 0 0"><a href="{link}" style="display:inline-block;'
        f"background:{NAVY};color:{CREAM};padding:12px 20px;border-radius:999px;"
        'font-weight:800;text-decoration:none">See your full season wrapped</a></p>'
        f'<p style="margin:12px 0 0;color:{NAVY};font-size:12px">Your week-by-week charts, '
        "your best teams and the pool's awards are in the app.</p>"
        "</div></div>"
    )
    return subject, html
