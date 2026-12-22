"""Tests for the season wrapped recap."""

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy.orm import Session

from app.auth.jwt import create_access_token
from app.core.exceptions import ForbiddenError
from app.models import League, LeagueMember, NflGame, NflWeek, Pick, User, WeeklyResult
from app.models.enums import GameStatus, LeagueRole, WeekStatus
from app.models.week_submission import WeekSubmission
from app.services import wrapped_service


def _user(db: Session, name: str) -> User:
    user = User(
        google_id=f"wrapped-test-{uuid.uuid4().hex}",
        email=f"{uuid.uuid4().hex}@example.com",
        display_name=name,
    )
    db.add(user)
    db.flush()
    return user


def _week(db: Session, season: int, number: int, status: WeekStatus) -> NflWeek:
    start = datetime(2026, 8, 1, tzinfo=timezone.utc) + timedelta(days=number * 7)
    week = NflWeek(
        season=season,
        week_number=number,
        start_date=start,
        end_date=start + timedelta(days=6),
        status=status,
    )
    db.add(week)
    db.flush()
    return week


def _game(db: Session, week: NflWeek, away: str, home: str, away_score: int, home_score: int):
    game = NflGame(
        week_id=week.id,
        espn_game_id=f"wrapped-test-{uuid.uuid4().hex}",
        kickoff_time=week.start_date + timedelta(hours=1),
        away_team=away,
        home_team=home,
        away_score=away_score,
        home_score=home_score,
        winning_team=(
            None if away_score == home_score else (home if home_score > away_score else away)
        ),
        is_tie=away_score == home_score,
        game_status=GameStatus.FINAL,
    )
    db.add(game)
    db.flush()
    return game


def _pick(db: Session, user: User, game: NflGame, team: str, confidence: int) -> None:
    won = game.winning_team == team
    db.add(
        Pick(
            user_id=user.id,
            game_id=game.id,
            picked_team=team,
            confidence_value=confidence,
            points_earned=confidence if won else 0,
        )
    )


@pytest.fixture()
def pool(db_session: Session):
    """Four members, two scored weeks of two games each, everyone submitted."""
    db = db_session
    owner = _user(db, "Owner")
    league = League(
        name="Wrapped Test League",
        owner_id=owner.id,
        season=2000 + int(uuid.uuid4().hex[:4], 16) % 100,
        invite_code=f"test-{uuid.uuid4().hex[:26]}",
        is_active=True,
    )
    db.add(league)
    db.flush()
    others = [_user(db, name) for name in ("Ann", "Bea", "Cal")]
    db.add(LeagueMember(league_id=league.id, user_id=owner.id, role=LeagueRole.OWNER))
    for user in others:
        db.add(LeagueMember(league_id=league.id, user_id=user.id, role=LeagueRole.MEMBER))
    members = [owner, *others]

    week1 = _week(db, league.season, 1, WeekStatus.COMPLETE)
    # KC beats BUF by 7; ARI upsets SF by 3.
    kc = _game(db, week1, "BUF", "KC", 14, 21)
    ari = _game(db, week1, "ARI", "SF", 20, 17)
    week2 = _week(db, league.season, 2, WeekStatus.COMPLETE)
    # CHI beats GB by 10; DAL and NYG tie.
    chi = _game(db, week2, "GB", "CHI", 3, 13)
    tie = _game(db, week2, "DAL", "NYG", 20, 20)

    # Owner: KC 2 (hit), ARI 1 (lonely hit) | CHI 2 (hit), DAL 1 (tie)
    _pick(db, owner, kc, "KC", 2)
    _pick(db, owner, ari, "ARI", 1)
    _pick(db, owner, chi, "CHI", 2)
    _pick(db, owner, tie, "DAL", 1)
    for user in others:
        # Everyone else: KC 1 (hit), SF 2 (miss) | GB 2 (miss), NYG 1 (tie)
        _pick(db, user, kc, "KC", 1)
        _pick(db, user, ari, "SF", 2)
        _pick(db, user, chi, "GB", 2)
        _pick(db, user, tie, "NYG", 1)

    for week, owner_points in ((week1, 3), (week2, 2)):
        for user in members:
            is_owner = user.id == owner.id
            db.add(WeekSubmission(user_id=user.id, week_id=week.id))
            db.add(
                WeeklyResult(
                    league_id=league.id,
                    week_id=week.id,
                    user_id=user.id,
                    total_points=owner_points if is_owner else (1 if week is week1 else 0),
                    correct_picks=1,
                    incorrect_picks=0,
                    weekly_rank=1 if is_owner else 2,
                )
            )
    db.flush()
    owner_member = db.query(LeagueMember).filter_by(league_id=league.id, user_id=owner.id).one()
    ann_member = db.query(LeagueMember).filter_by(league_id=league.id, user_id=others[0].id).one()
    return league, owner_member, ann_member


def test_members_cannot_open_wrapped_before_week_18(db_session: Session, pool) -> None:
    league, _, ann = pool
    status = wrapped_service.get_status(db_session, league=league, member=ann)
    assert status.unlocked is False
    assert status.can_preview is False
    with pytest.raises(ForbiddenError):
        wrapped_service.get_member_wrapped(db_session, league=league, member=ann)


def test_commissioner_can_preview_before_week_18(db_session: Session, pool) -> None:
    league, owner, _ = pool
    wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)
    assert wrapped.is_preview is True
    assert wrapped.member_name == "Owner"


def test_wrapped_opens_for_everyone_once_week_18_is_final(db_session: Session, pool) -> None:
    league, _, ann = pool
    _week(db_session, league.season, 18, WeekStatus.COMPLETE)
    status = wrapped_service.get_status(db_session, league=league, member=ann)
    assert status.unlocked is True
    wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=ann)
    assert wrapped.is_preview is False
    assert wrapped.member_name == "Ann"


def test_wrapped_season_numbers(db_session: Session, pool) -> None:
    league, owner, _ = pool
    wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)

    assert wrapped.total_points == 5
    assert wrapped.season_rank == 1
    assert wrapped.member_count == 4
    assert wrapped.weeks_played == 2
    # The tie counts as neither a hit nor a miss.
    assert (wrapped.correct_picks, wrapped.incorrect_picks) == (3, 0)
    assert wrapped.weekly_wins == 2
    assert wrapped.weeks_above_pool_average == 2
    assert wrapped.best_week is not None and wrapped.best_week.week_number == 1
    assert [week.season_rank for week in wrapped.weeks] == [1, 1]


def test_margin_score_is_margin_times_confidence_signed_by_result(
    db_session: Session, pool
) -> None:
    league, owner, ann = pool
    owner_wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)
    # Week 1: KC by 7 x 2 + ARI by 3 x 1 = 17. Week 2: CHI by 10 x 2, tie adds 0 = 20.
    assert [week.margin_score for week in owner_wrapped.weeks] == [17, 20]
    assert [week.cumulative_margin_score for week in owner_wrapped.weeks] == [17, 37]
    assert owner_wrapped.margin_score_total == 37
    assert owner_wrapped.margin_score_rank == 1

    _week(db_session, league.season, 18, WeekStatus.COMPLETE)
    ann_wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=ann)
    # Week 1: KC by 7 x 1 - SF lost by 3 x 2 = 1. Week 2: GB lost by 10 x 2 = -20.
    assert [week.margin_score for week in ann_wrapped.weeks] == [1, -20]
    assert ann_wrapped.margin_score_total == -19
    # Pool average for week 1: (17 + 1 + 1 + 1) / 4.
    assert ann_wrapped.weeks[0].pool_average_margin_score == 5.0


def test_team_records_for_and_against(db_session: Session, pool) -> None:
    league, owner, ann = pool
    _week(db_session, league.season, 18, WeekStatus.COMPLETE)
    wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=ann)
    teams = {team.team: team for team in wrapped.teams}

    assert (teams["SF"].picked_for, teams["SF"].losses_for, teams["SF"].points_lost) == (1, 1, 2)
    assert (teams["ARI"].picked_against, teams["ARI"].losses_against) == (1, 1)
    assert (teams["KC"].wins_for, teams["KC"].points_earned) == (1, 1)
    assert (teams["BUF"].picked_against, teams["BUF"].wins_against) == (1, 1)
    # A tie is neither a win nor a loss either way.
    assert (teams["NYG"].picked_for, teams["NYG"].wins_for, teams["NYG"].losses_for) == (1, 0, 0)
    assert wrapped.worst_team is not None and wrapped.worst_team.team in {"GB", "SF"}


def test_lonely_hits_misses_awards_and_persona(db_session: Session, pool) -> None:
    league, owner, _ = pool
    wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)

    # ARI and CHI: each picked by 1 of 4; the bigger confidence comes first.
    assert wrapped.lonely_hit_count == 2
    assert [(hit.team, hit.pickers, hit.game_pickers) for hit in wrapped.lonely_hits] == [
        ("CHI", 1, 4),
        ("ARI", 1, 4),
    ]
    assert wrapped.biggest_misses == []
    assert wrapped.persona.title == "The Front-Runner"
    awards = {award.key: award for award in wrapped.awards}
    assert awards["margin"].member_name == "Owner"
    assert awards["contrarian"].value == "2 wins against the room"
    assert awards["best_week"].value == "3 pts in Week 1"


def test_wrapped_routes(client, db_session: Session, owner_user: User) -> None:
    league = League(
        name="Wrapped Route League",
        owner_id=owner_user.id,
        season=2099,
        invite_code=f"test-{uuid.uuid4().hex[:26]}",
        is_active=True,
    )
    db_session.add(league)
    db_session.flush()
    db_session.add(LeagueMember(league_id=league.id, user_id=owner_user.id, role=LeagueRole.OWNER))
    db_session.flush()

    access_token, _ = create_access_token(owner_user.id)
    headers = {"Authorization": f"Bearer {access_token}"}
    status = client.get("/api/v1/leaderboard/wrapped/status", headers=headers)
    assert status.status_code == 200
    assert status.json()["data"] == {
        "season": 2099,
        "unlocked": False,
        "canPreview": True,
        "unlocksAfterWeek": 18,
    }
    # No scored weeks yet.
    assert client.get("/api/v1/leaderboard/wrapped", headers=headers).status_code == 404


def test_unique_stats_are_only_what_nobody_else_matched(db_session: Session, pool) -> None:
    league, owner, ann = pool
    owner_wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)
    by_key = {stat.key: stat for stat in owner_wrapped.unique_stats}
    assert list(by_key) == [
        "solo_call",
        "biggest_pick",
        "streak",
        "weekly_win",
        "team_wins",
        "team_loyal",
        "team_points",
        "team_fade",
    ]
    # CHI (confidence 2) beats ARI (confidence 1) as the solo call to show.
    assert by_key["solo_call"].headline == "Only you took CHI"
    assert by_key["solo_call"].detail == (
        "Week 2, over GB. 3 others went the other way, and CHI won. You did it 1 more time too."
    )
    assert "+20 margin score" in by_key["biggest_pick"].detail
    # The tie in week 2 neither extends nor breaks the run of 3.
    assert by_key["streak"].headline == "3 straight correct picks"
    assert by_key["weekly_win"].headline == "Week 1 was all yours"

    _week(db_session, league.season, 18, WeekStatus.COMPLETE)
    ann_wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=ann)
    # Ann's picks match Bea's and Cal's exactly, so nothing is hers alone.
    assert ann_wrapped.unique_stats == []


def test_signature_pick_fills_in_when_little_else_is_unique(db_session: Session, pool) -> None:
    league, _, ann = pool
    _week(db_session, league.season, 18, WeekStatus.COMPLETE)
    # Ann puts 3 on KC and Bea puts 4, values nobody else used on KC. Bea's bigger pick
    # takes the team and biggest-pick leads, so Ann is left with only her exact call.
    bea = db_session.query(User).filter_by(display_name="Bea").one()
    for user_id, confidence in ((ann.user_id, 3), (bea.id, 4)):
        kc_pick = (
            db_session.query(Pick)
            .join(NflGame, NflGame.id == Pick.game_id)
            .filter(Pick.user_id == user_id, NflGame.home_team == "KC")
            .one()
        )
        kc_pick.confidence_value = confidence
    db_session.flush()
    wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=ann)
    assert [stat.key for stat in wrapped.unique_stats] == ["signature_pick"]
    assert wrapped.unique_stats[0].headline == "Only you put 3 on KC"


def test_wrapped_emails_wait_for_week_18(db_session: Session, pool, mock_email_service) -> None:
    from app.jobs.season_wrapped import send_season_wrapped_emails

    run = send_season_wrapped_emails(db_session, send=True)
    assert run.sent == 0
    assert "Week 18" in run.reason
    mock_email_service.assert_not_called()


def test_wrapped_emails_dry_run_sends_nothing(
    db_session: Session, pool, mock_email_service
) -> None:
    from app.jobs.season_wrapped import send_season_wrapped_emails
    from app.models.notification_delivery import NotificationDelivery

    league, _, _ = pool
    _week(db_session, league.season, 18, WeekStatus.COMPLETE)
    run = send_season_wrapped_emails(db_session)
    assert (run.ready, run.sent) == (4, 0)
    mock_email_service.assert_not_called()
    assert db_session.query(NotificationDelivery).count() == 0


def test_wrapped_emails_send_once_per_member(db_session: Session, pool, mock_email_service) -> None:
    from app.jobs.season_wrapped import send_season_wrapped_emails

    league, _, _ = pool
    _week(db_session, league.season, 18, WeekStatus.COMPLETE)
    run = send_season_wrapped_emails(db_session, send=True)
    assert run.sent == 4
    assert mock_email_service.call_count == 4
    subjects = {call.kwargs["subject"] for call in mock_email_service.call_args_list}
    assert f"Owner, your {league.season} Wrapped Test League season, wrapped" in subjects

    again = send_season_wrapped_emails(db_session, send=True)
    assert (again.sent, again.already_sent) == (0, 4)
    assert mock_email_service.call_count == 4


def test_wrapped_email_escapes_member_text(db_session: Session, pool) -> None:
    from app.services.wrapped_email import render_wrapped_email

    league, owner, _ = pool
    wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)
    wrapped.member_name = "<b>Owner</b>"
    subject, html = render_wrapped_email(
        wrapped, league_name="Pool & Friends", app_url="https://pool.example/"
    )
    assert "<b>Owner</b>" not in html
    assert "&lt;b&gt;Owner&lt;/b&gt;" in html
    assert "Pool &amp; Friends" in html
    assert 'href="https://pool.example/wrapped"' in html
    assert "Only you took CHI" in html


def test_wrapped_email_leaves_out_a_low_finish(db_session: Session, pool) -> None:
    from app.services.wrapped_email import render_wrapped_email

    league, owner, _ = pool
    wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)
    _, html = render_wrapped_email(wrapped, league_name="Pool", app_url="https://pool.example")
    assert "Standing" in html
    wrapped.season_rank = wrapped.member_count
    wrapped.correct_picks, wrapped.incorrect_picks = 3, 5
    wrapped.margin_score_total = -40
    _, html = render_wrapped_email(wrapped, league_name="Pool", app_url="https://pool.example")
    assert "Standing" not in html
    assert "3-5" in html
    assert "-40" in html
    assert "Points" in html


def test_highlights_only_show_where_the_member_beat_the_pool(db_session: Session, pool) -> None:
    league, owner, ann = pool
    owner_wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)
    by_key = {h.key: h for h in owner_wrapped.highlights}
    # Owner beat everyone on upsets (2 wins vs 0) and on the best week against the pool.
    assert by_key["upsets"].value == "2 wins"
    assert by_key["upsets"].pool_value == "0 wins"
    assert (by_key["upsets"].rank, by_key["upsets"].field_size) == (1, 4)
    assert by_key["upsets"].tied is False
    assert by_key["best_week_gap"].rank == 1
    # Everyone played both weeks, so nobody beats the average there.
    assert "weeks_played" not in by_key

    _week(db_session, league.season, 18, WeekStatus.COMPLETE)
    ann_wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=ann)
    # Ann matched Bea and Cal and trailed Owner, so she is never above the average.
    assert ann_wrapped.highlights == []


def test_profit_shows_only_for_members_who_came_out_ahead(db_session: Session, pool) -> None:
    league, owner, ann = pool
    owner_wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)
    # 4 entries a week: $20 / $10 / $10. Owner won both weeks; two $10 buy-ins.
    assert owner_wrapped.profit is not None
    assert owner_wrapped.profit.winnings_cents == 4000
    assert owner_wrapped.profit.buy_ins_cents == 2000
    assert owner_wrapped.profit.net_cents == 2000
    assert [(w.week_number, w.place, w.cents) for w in owner_wrapped.profit.paid_weeks] == [
        (1, 1, 2000),
        (2, 1, 2000),
    ]

    _week(db_session, league.season, 18, WeekStatus.COMPLETE)
    ann_wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=ann)
    # Ann tied two others for 2nd each week and split $20 three ways: a net loss, so no profit.
    assert ann_wrapped.profit is None


def test_climber_title_needs_a_top_half_finish() -> None:
    from types import SimpleNamespace

    def member(ranks: list[int]) -> wrapped_service._MemberStats:
        stats = wrapped_service._MemberStats(user_id=uuid.uuid4(), name="Member")
        stats.weeks = [SimpleNamespace(season_rank=rank, points=50) for rank in ranks]
        return stats

    players = [member([5, 5, 5, 5]) for _ in range(9)]
    low = member([9, 8, 7, 6])
    high = member([7, 6, 5, 4])

    def title(stats: wrapped_service._MemberStats) -> str:
        return wrapped_service._persona(
            stats,
            season_rank=stats.weeks[-1].season_rank,
            players=[*players, stats],
            pool_big_swing_rate=0.5,
            last_week=4,
        ).title

    assert title(high) == "The Steady Climber"
    assert title(low) == "The Grinder"


def test_solo_hits_and_pool_records_by_team(db_session: Session, pool) -> None:
    league, owner, _ = pool
    wrapped = wrapped_service.get_member_wrapped(db_session, league=league, member=owner)

    # Owner alone took CHI and ARI, and both won; the bigger confidence comes first.
    assert [(hit.team, hit.confidence, hit.game_pickers) for hit in wrapped.solo_hits] == [
        ("CHI", 2, 4),
        ("ARI", 1, 4),
    ]
    teams = {team.team: team for team in wrapped.teams}
    # Every pick in the KC game hit; in the ARI game only the owner's did.
    assert teams["KC"].pool_hit_rate == 1.0
    assert teams["ARI"].pool_hit_rate == 0.25
    # The DAL and NYG tie decided nothing.
    assert teams["DAL"].pool_hit_rate is None
