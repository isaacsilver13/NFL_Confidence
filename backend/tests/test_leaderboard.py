"""Tests for leaderboard aggregation and member trends."""

import uuid
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.orm import Session

from app.core.exceptions import NotFoundError, ValidationError
from app.models import (
    League,
    LeagueMember,
    MnfGuess,
    NflGame,
    NflWeek,
    Pick,
    SeasonResult,
    User,
    WeeklyResult,
    WeekSubmission,
)
from app.models.enums import GameStatus, LeagueRole, WeekStatus
from app.schemas.leaderboard import LeaderboardMemberRead
from app.services import leaderboard_service

CHICAGO = ZoneInfo("America/Chicago")


def _user(db: Session, name: str) -> User:
    user = User(
        google_id=f"leaderboard-test-{uuid.uuid4().hex}",
        email=f"{uuid.uuid4().hex}@example.com",
        display_name=name,
    )
    db.add(user)
    db.flush()
    return user


def _league(db: Session, owner: User) -> League:
    league = League(
        name="Leaderboard Test League",
        owner_id=owner.id,
        season=2000 + int(uuid.uuid4().hex[:4], 16) % 100,
        invite_code=f"test-{uuid.uuid4().hex[:26]}",
        is_active=True,
    )
    db.add(league)
    db.flush()
    return league


def _week_and_games(db: Session, league: League, week_number: int) -> tuple[NflWeek, list[NflGame]]:
    start = datetime(2026, 8, 1, tzinfo=timezone.utc) + timedelta(days=week_number * 7)
    week = NflWeek(
        season=league.season,
        week_number=week_number,
        start_date=start,
        end_date=start + timedelta(days=6),
        status=WeekStatus.COMPLETE,
    )
    db.add(week)
    db.flush()
    games = [
        NflGame(
            week_id=week.id,
            espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}-{index}",
            kickoff_time=start + timedelta(hours=index),
            away_team=away,
            home_team=home,
            away_score=14,
            home_score=21,
            winning_team=home,
            game_status=GameStatus.FINAL,
            is_tie=False,
        )
        for index, (away, home) in enumerate((("BUF", "KC"), ("GB", "CHI")), start=1)
    ]
    db.add_all(games)
    db.flush()
    return week, games


def _submit(db: Session, *, user: User, week: NflWeek) -> None:
    """The weekly leaderboard only counts members with a WeekSubmission row."""
    db.add(WeekSubmission(user_id=user.id, week_id=week.id))
    db.flush()


def _members(db: Session, league: League) -> tuple[User, User]:
    owner = db.get(User, league.owner_id)
    assert owner is not None
    challenger = _user(db, "Challenger")
    db.add_all(
        [
            LeagueMember(league_id=league.id, user_id=owner.id, role=LeagueRole.OWNER),
            LeagueMember(league_id=league.id, user_id=challenger.id, role=LeagueRole.MEMBER),
        ]
    )
    db.flush()
    return owner, challenger


def test_weekly_leaderboard_returns_ranked_members(db_session: Session) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    week, _ = _week_and_games(db_session, league, 2)
    _submit(db_session, user=owner, week=week)
    _submit(db_session, user=challenger, week=week)
    db_session.add_all(
        [
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=owner.id,
                total_points=17,
                correct_picks=2,
                incorrect_picks=0,
                weekly_rank=1,
            ),
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=challenger.id,
                total_points=8,
                correct_picks=1,
                incorrect_picks=1,
                weekly_rank=2,
            ),
        ]
    )

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=2)

    assert [member.member_name for member in result.standings] == ["Owner", "Challenger"]
    assert [member.total_points for member in result.standings] == [17, 8]


def _night_week(
    db: Session, league: League, week_number: int, *, sunday: date, final: bool
) -> tuple[NflWeek, list[NflGame]]:
    """A week with one Sunday afternoon game, one Sunday night game and two Monday games."""
    assert sunday.weekday() == 6
    monday = sunday + timedelta(days=1)
    slots = [
        (sunday, time(13, 0), "NYJ", "MIA"),
        (sunday, time(19, 20), "BUF", "KC"),
        (monday, time(18, 15), "GB", "CHI"),
        (monday, time(19, 15), "DAL", "LAR"),
    ]
    week = NflWeek(
        season=league.season,
        week_number=week_number,
        start_date=datetime.combine(sunday - timedelta(days=4), time(), tzinfo=timezone.utc),
        end_date=datetime.combine(monday + timedelta(days=1), time(), tzinfo=timezone.utc),
        status=WeekStatus.COMPLETE if final else WeekStatus.REGULAR,
    )
    db.add(week)
    db.flush()
    games = [
        NflGame(
            week_id=week.id,
            espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}-{index}",
            kickoff_time=datetime.combine(day, at, tzinfo=CHICAGO),
            away_team=away,
            home_team=home,
            away_score=14 if final else None,
            home_score=21 if final else None,
            winning_team=home if final else None,
            game_status=GameStatus.FINAL if final else GameStatus.SCHEDULED,
            is_tie=False,
        )
        for index, (day, at, away, home) in enumerate(slots, start=1)
    ]
    db.add_all(games)
    db.flush()
    return week, games


def _weekly_results(db: Session, league: League, week: NflWeek, *users: User) -> None:
    for rank, user in enumerate(users, start=1):
        db.add(
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=user.id,
                total_points=20 - rank,
                correct_picks=2,
                incorrect_picks=0,
                weekly_rank=rank,
            )
        )
    db.flush()


def test_weekly_leaderboard_night_games_are_sunday_night_and_monday_games(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    week, games = _night_week(db_session, league, 2, sunday=date(2026, 9, 13), final=True)
    _submit(db_session, user=owner, week=week)
    _submit(db_session, user=challenger, week=week)
    _weekly_results(db_session, league, week, owner, challenger)
    db_session.add_all(
        [
            Pick(user_id=owner.id, game_id=games[0].id, picked_team="MIA", confidence_value=1),
            Pick(user_id=owner.id, game_id=games[1].id, picked_team="KC", confidence_value=10),
            Pick(user_id=owner.id, game_id=games[3].id, picked_team="DAL", confidence_value=5),
            Pick(
                user_id=challenger.id,
                game_id=games[2].id,
                picked_team="CHI",
                confidence_value=7,
                voided_at=datetime(2026, 9, 14, tzinfo=timezone.utc),
            ),
        ]
    )

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=2)

    assert [(g.away_team, g.home_team) for g in result.night_games] == [
        ("BUF", "KC"),
        ("GB", "CHI"),
        ("DAL", "LAR"),
    ]
    owner_row = next(m for m in result.standings if m.member_name == "Owner")
    challenger_row = next(m for m in result.standings if m.member_name == "Challenger")
    assert [(p.team, p.confidence) for p in owner_row.night_game_picks] == [
        ("KC", 10),
        ("DAL", 5),
    ]
    assert challenger_row.night_game_picks == []


def test_weekly_leaderboard_hides_night_games_until_sunday_night_kickoff(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, _ = _members(db_session, league)
    week, games = _night_week(db_session, league, 2, sunday=date(2030, 9, 15), final=False)
    _submit(db_session, user=owner, week=week)
    _weekly_results(db_session, league, week, owner)
    db_session.add(
        Pick(user_id=owner.id, game_id=games[1].id, picked_team="KC", confidence_value=3)
    )

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=2)

    assert result.night_games == []
    assert result.standings[0].night_game_picks == []
    assert result.picks_revealed is False


def test_weekly_leaderboard_shows_night_games_once_sunday_night_has_kicked_off(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, _ = _members(db_session, league)
    week, games = _night_week(db_session, league, 2, sunday=date(2026, 9, 13), final=False)
    future_monday = date(2030, 9, 16)  # Sunday night has kicked off; Monday has not
    games[2].kickoff_time = datetime.combine(future_monday, time(18, 15), tzinfo=CHICAGO)
    games[3].kickoff_time = datetime.combine(future_monday, time(19, 15), tzinfo=CHICAGO)
    _submit(db_session, user=owner, week=week)
    _weekly_results(db_session, league, week, owner)
    db_session.add_all(
        [
            Pick(user_id=owner.id, game_id=games[1].id, picked_team="KC", confidence_value=3),
            Pick(user_id=owner.id, game_id=games[2].id, picked_team="CHI", confidence_value=2),
        ]
    )

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=2)

    assert result.picks_revealed is True
    assert len(result.night_games) == 3
    assert [(p.team, p.confidence) for p in result.standings[0].night_game_picks] == [
        ("KC", 3),
        ("CHI", 2),
    ]


def test_weekly_leaderboard_counts_complete_autosaved_card_as_submitted(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    week, games = _week_and_games(db_session, league, 2)
    _weekly_results(db_session, league, week, owner, challenger)
    db_session.add_all(
        [
            # Owner never pressed Submit but saved a complete 1..N card.
            Pick(user_id=owner.id, game_id=games[0].id, picked_team="KC", confidence_value=1),
            Pick(user_id=owner.id, game_id=games[1].id, picked_team="CHI", confidence_value=2),
            # Challenger saved an incomplete card (one game only), so still excluded.
            Pick(user_id=challenger.id, game_id=games[0].id, picked_team="KC", confidence_value=2),
        ]
    )
    db_session.flush()

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=2)

    assert [m.member_name for m in result.standings] == ["Owner"]


def test_weekly_leaderboard_complete_card_needs_confidences_one_through_n(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, _ = _members(db_session, league)
    week, games = _week_and_games(db_session, league, 2)
    _weekly_results(db_session, league, week, owner)
    db_session.add_all(
        [
            Pick(user_id=owner.id, game_id=games[0].id, picked_team="KC", confidence_value=2),
            Pick(user_id=owner.id, game_id=games[1].id, picked_team="CHI", confidence_value=3),
        ]
    )
    db_session.flush()

    with pytest.raises(NotFoundError):
        leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=2)


def test_weekly_leaderboard_excludes_members_without_a_submission(db_session: Session) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    week, _ = _week_and_games(db_session, league, 2)
    _submit(db_session, user=owner, week=week)
    db_session.add_all(
        [
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=owner.id,
                total_points=17,
                correct_picks=2,
                incorrect_picks=0,
                weekly_rank=1,
            ),
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=challenger.id,
                total_points=8,
                correct_picks=1,
                incorrect_picks=1,
                weekly_rank=2,
            ),
        ]
    )

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=2)

    assert [member.member_name for member in result.standings] == ["Owner"]


def test_weekly_leaderboard_reports_points_remaining_on_unfinished_games(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    week = NflWeek(
        season=league.season,
        week_number=5,
        start_date=datetime(2026, 10, 1, tzinfo=timezone.utc),
        end_date=datetime(2026, 10, 8, tzinfo=timezone.utc),
        status=WeekStatus.REGULAR,
    )
    db_session.add(week)
    db_session.flush()
    decided_game = NflGame(
        week_id=week.id,
        espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}",
        kickoff_time=week.start_date,
        away_team="BUF",
        home_team="KC",
        away_score=14,
        home_score=21,
        winning_team="KC",
        game_status=GameStatus.FINAL,
        is_tie=False,
    )
    live_game = NflGame(
        week_id=week.id,
        espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}",
        kickoff_time=week.start_date + timedelta(hours=1),
        away_team="GB",
        home_team="CHI",
        game_status=GameStatus.LIVE,
    )
    voided_game = NflGame(
        week_id=week.id,
        espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}",
        kickoff_time=week.start_date + timedelta(hours=2),
        away_team="DAL",
        home_team="NYG",
        game_status=GameStatus.SCHEDULED,
    )
    db_session.add_all([decided_game, live_game, voided_game])
    db_session.flush()
    _submit(db_session, user=owner, week=week)
    db_session.add_all(
        [
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=owner.id,
                total_points=10,
                correct_picks=1,
                incorrect_picks=0,
                weekly_rank=1,
            ),
            Pick(
                user_id=owner.id,
                game_id=decided_game.id,
                picked_team="KC",
                confidence_value=10,
                locked_at=decided_game.kickoff_time,
                points_earned=10,
            ),
            Pick(
                user_id=owner.id,
                game_id=live_game.id,
                picked_team="GB",
                confidence_value=5,
                locked_at=live_game.kickoff_time,
            ),
            Pick(
                user_id=owner.id,
                game_id=voided_game.id,
                picked_team="DAL",
                confidence_value=7,
                locked_at=voided_game.kickoff_time,
                voided_at=datetime(2026, 10, 1, tzinfo=timezone.utc),
                voided_by_user_id=owner.id,
            ),
        ]
    )
    db_session.flush()

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=5)

    owner_row = next(member for member in result.standings if member.member_name == "Owner")
    assert owner_row.points_remaining == 5
    assert owner_row.max_points_possible == 15


def _live_week_standings(
    db: Session, rows: list[tuple[str, int, int]], *, settled_games: int = 0
) -> dict[str, LeaderboardMemberRead]:
    """Weekly standings for a live week with one unfinished game.

    Each row is (name, points so far, confidence riding on the unfinished game).
    `settled_games` adds that many already-final games nobody has a pick on.
    """
    owner = _user(db, "Owner")
    league = _league(db, owner)
    week = NflWeek(
        season=league.season,
        week_number=6,
        start_date=datetime(2026, 10, 8, tzinfo=timezone.utc),
        end_date=datetime(2026, 10, 15, tzinfo=timezone.utc),
        status=WeekStatus.REGULAR,
    )
    db.add(week)
    db.flush()
    live_game = NflGame(
        week_id=week.id,
        espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}",
        kickoff_time=week.start_date,
        away_team="GB",
        home_team="CHI",
        game_status=GameStatus.LIVE,
    )
    db.add(live_game)
    db.add_all(
        NflGame(
            week_id=week.id,
            espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}",
            kickoff_time=week.start_date,
            away_team="BUF",
            home_team="KC",
            winning_team="KC",
            game_status=GameStatus.FINAL,
        )
        for _ in range(settled_games)
    )
    db.flush()
    for name, points, confidence in rows:
        user = _user(db, name)
        db.add(LeagueMember(league_id=league.id, user_id=user.id, role=LeagueRole.MEMBER))
        _submit(db, user=user, week=week)
        db.add_all(
            [
                WeeklyResult(
                    league_id=league.id,
                    week_id=week.id,
                    user_id=user.id,
                    total_points=points,
                    correct_picks=1,
                    incorrect_picks=0,
                    weekly_rank=1,
                ),
                Pick(
                    user_id=user.id,
                    game_id=live_game.id,
                    picked_team="GB",
                    confidence_value=confidence,
                    locked_at=live_game.kickoff_time,
                ),
            ]
        )
    db.flush()
    result = leaderboard_service.get_weekly_leaderboard(db, league=league, week_number=6)
    return {member.member_name: member for member in result.standings}


def _impact_week(db: Session, *, kickoff: datetime) -> League:
    """Live week, two unfinished games. Only game 1 can move the paid top three.

    P and Q lead untouched. R (picked BUF) and S (picked KC) fight for third on game 1;
    nobody picked game 2.
    """
    owner = _user(db, "Owner")
    league = _league(db, owner)
    week = NflWeek(
        season=league.season,
        week_number=7,
        start_date=kickoff,
        end_date=kickoff + timedelta(days=6),
        status=WeekStatus.REGULAR,
    )
    db.add(week)
    db.flush()
    game1, game2 = (
        NflGame(
            week_id=week.id,
            espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}",
            kickoff_time=kickoff,
            away_team=away,
            home_team=home,
            game_status=GameStatus.LIVE,
        )
        for away, home in (("BUF", "KC"), ("GB", "CHI"))
    )
    db.add_all([game1, game2])
    db.flush()
    for name, points, team in (("P", 20, None), ("Q", 19, None), ("R", 10, "BUF"), ("S", 12, "KC")):
        user = _user(db, name)
        db.add(LeagueMember(league_id=league.id, user_id=user.id, role=LeagueRole.MEMBER))
        _submit(db, user=user, week=week)
        db.add(
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=user.id,
                total_points=points,
                correct_picks=1,
                incorrect_picks=0,
                weekly_rank=1,
            )
        )
        if team:
            db.add(
                Pick(
                    user_id=user.id,
                    game_id=game1.id,
                    picked_team=team,
                    confidence_value=5,
                    locked_at=kickoff,
                )
            )
    db.flush()
    return league


def test_weekly_leaderboard_flags_games_that_can_change_the_paid_top_three(
    db_session: Session,
) -> None:
    league = _impact_week(db_session, kickoff=datetime(2026, 10, 15, tzinfo=timezone.utc))

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=7)

    assert result.impactful_games is not None
    assert [(g.away_team, g.home_team) for g in result.impactful_games] == [("BUF", "KC")]


def test_weekly_leaderboard_hides_impactful_games_until_picks_are_revealed(
    db_session: Session,
) -> None:
    league = _impact_week(db_session, kickoff=datetime.now(timezone.utc) + timedelta(days=2))

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=7)

    assert result.impactful_games is None


def test_weekly_leaderboard_breaks_ties_with_monday_night_points_guess(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    kickoff = datetime(2026, 10, 12, 18, 0, tzinfo=timezone.utc)  # a Monday
    week = NflWeek(
        season=league.season,
        week_number=8,
        start_date=kickoff - timedelta(days=2),
        end_date=kickoff + timedelta(days=4),
        status=WeekStatus.COMPLETE,
    )
    db_session.add(week)
    db_session.flush()
    db_session.add(
        NflGame(
            week_id=week.id,
            espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}",
            kickoff_time=kickoff,
            away_team="DAL",
            home_team="PHI",
            away_score=20,
            home_score=24,
            winning_team="PHI",
            game_status=GameStatus.FINAL,
        )
    )
    # Identical weeks; A would win the name tie-break but guessed 60 against a real 44.
    for name, guess in (("A", 60), ("B", 45)):
        user = _user(db_session, name)
        db_session.add(LeagueMember(league_id=league.id, user_id=user.id, role=LeagueRole.MEMBER))
        db_session.add(MnfGuess(user_id=user.id, week_id=week.id, points=guess, yards=500))
        db_session.add(WeekSubmission(user_id=user.id, week_id=week.id))
        db_session.add(
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=user.id,
                total_points=10,
                correct_picks=1,
                incorrect_picks=0,
                weekly_rank=1,
            )
        )
    db_session.flush()

    result = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=8)

    assert [(m.member_name, m.rank) for m in result.standings] == [("B", 1), ("A", 2)]


def test_weekly_leaderboard_marks_members_who_cannot_reach_the_top_three(
    db_session: Session,
) -> None:
    standings = _live_week_standings(
        db_session,
        [
            ("A", 30, 5),
            ("B", 28, 5),
            ("C", 26, 5),
            ("D", 10, 5),  # max 15; A, B, C already above
            ("E", 25, 5),  # max 30; nobody is strictly above, A only ties
            ("F", 20, 5),  # max 25; A, B, C above (E only ties)
            ("G", 20, 9),  # max 29; only A is above
        ],
    )

    assert {name: member.is_eliminated for name, member in standings.items()} == {
        "A": False,
        "B": False,
        "C": False,
        "D": True,
        "E": False,
        "F": True,
        "G": False,
    }
    assert standings["D"].max_points_possible == 15


def test_weekly_leaderboard_eliminates_members_whose_only_path_needs_a_shared_game_to_flip(
    db_session: Session,
) -> None:
    # Everyone picked GB for 10 on the last game. D could reach 34, above every rival's
    # current points, but a GB win lifts A, B and C too, and a GB loss leaves D on 24.
    standings = _live_week_standings(
        db_session,
        [("A", 30, 10), ("B", 28, 10), ("C", 26, 10), ("D", 24, 10)],
        settled_games=1,
    )

    assert {name: member.is_eliminated for name, member in standings.items()} == {
        "A": False,
        "B": False,
        "C": False,
        "D": True,
    }


def test_weekly_leaderboard_keeps_members_tied_for_third_alive(db_session: Session) -> None:
    standings = _live_week_standings(
        db_session,
        [("A", 30, 5), ("B", 28, 5), ("C", 26, 5), ("D", 26, 5), ("E", 25, 5)],
        settled_games=1,
    )

    # C and D stay level in every outcome, so both share third; E trails in every outcome.
    assert {name: member.is_eliminated for name, member in standings.items()} == {
        "A": False,
        "B": False,
        "C": False,
        "D": False,
        "E": True,
    }


def test_weekly_leaderboard_eliminates_nobody_with_three_or_fewer_members(
    db_session: Session,
) -> None:
    standings = _live_week_standings(db_session, [("A", 30, 1), ("B", 28, 1), ("C", 0, 1)])

    assert not any(member.is_eliminated for member in standings.values())


def test_outcome_scenarios_project_the_four_night_game_combinations(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    third = _user(db_session, "Third")
    db_session.add(LeagueMember(league_id=league.id, user_id=third.id, role=LeagueRole.MEMBER))
    week, games = _night_week(db_session, league, 6, sunday=date(2026, 9, 13), final=False)
    for user in (owner, challenger, third):
        _submit(db_session, user=user, week=week)
    db_session.add_all(
        [
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=owner.id,
                total_points=10,
                correct_picks=1,
                highest_confidence_loss=0,
            ),
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=challenger.id,
                total_points=11,
                correct_picks=2,
                highest_confidence_loss=0,
            ),
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=third.id,
                total_points=4,
                correct_picks=1,
                highest_confidence_loss=0,
            ),
            Pick(user_id=owner.id, game_id=games[1].id, picked_team="KC", confidence_value=10),
            Pick(user_id=owner.id, game_id=games[3].id, picked_team="LAR", confidence_value=2),
            Pick(user_id=challenger.id, game_id=games[1].id, picked_team="BUF", confidence_value=4),
            Pick(user_id=challenger.id, game_id=games[3].id, picked_team="DAL", confidence_value=3),
        ]
    )
    db_session.flush()
    results = leaderboard_service.weekly_result_repository.list_by_league_and_week(
        db_session, league_id=league.id, week_id=week.id
    )
    picks = leaderboard_service.pick_repository.list_by_week_and_users(
        db_session, week_id=week.id, user_ids={owner.id, challenger.id, third.id}
    )

    scenarios = leaderboard_service._outcome_scenarios(
        results=results, games=[games[1], games[3]], picks=picks
    )

    assert [(scenario.sunday_winner, scenario.monday_winner) for scenario in scenarios] == [
        ("BUF", "DAL"),
        ("BUF", "LAR"),
        ("KC", "DAL"),
        ("KC", "LAR"),
    ]
    assert scenarios[0].first_place == ["Challenger"]
    assert scenarios[3].first_place == ["Owner"]
    assert scenarios[3].second_place == ["Challenger"]
    assert scenarios[3].third_place == ["Third"]


def test_outcome_scenarios_are_available_only_for_one_sunday_and_one_monday_game(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    week, games = _night_week(db_session, league, 7, sunday=date(2026, 9, 13), final=False)
    games[0].game_status = GameStatus.FINAL
    games[2].game_status = GameStatus.FINAL

    # Opens the moment the afternoon slate is final, before Sunday night kicks off.
    assert leaderboard_service._outcome_scenario_games(db_session, week=week) == [
        games[1],
        games[3],
    ]
    games[2].game_status = GameStatus.SCHEDULED
    assert leaderboard_service._outcome_scenario_games(db_session, week=week) == []

    # Stays available after Sunday night ends, through Monday night and the rest of the week.
    games[2].game_status = GameStatus.FINAL
    games[1].game_status = GameStatus.FINAL
    games[1].winning_team = "KC"
    assert leaderboard_service._outcome_scenario_games(db_session, week=week) == [
        games[1],
        games[3],
    ]
    scenarios = leaderboard_service._outcome_scenarios(
        results=[], games=[games[1], games[3]], picks=[]
    )
    assert [(s.sunday_winner, s.monday_winner) for s in scenarios] == [("KC", "DAL"), ("KC", "LAR")]


def test_season_standings_returns_aggregate_rows(db_session: Session) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    db_session.add_all(
        [
            SeasonResult(
                league_id=league.id,
                user_id=owner.id,
                season=league.season,
                total_points=42,
                weekly_wins=2,
                first_place_finishes=2,
                second_place_finishes=0,
                third_place_finishes=0,
                current_rank=1,
            ),
            SeasonResult(
                league_id=league.id,
                user_id=challenger.id,
                season=league.season,
                total_points=31,
                weekly_wins=0,
                first_place_finishes=0,
                second_place_finishes=1,
                third_place_finishes=1,
                current_rank=2,
            ),
        ]
    )

    result = leaderboard_service.get_season_standings(db_session, league=league)

    assert result.season == league.season
    assert result.standings[0].weekly_wins == 2
    assert result.standings[1].third_place_finishes == 1


def test_season_standings_count_completed_weeks_played(db_session: Session) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    db_session.add_all(
        [
            SeasonResult(
                league_id=league.id, user_id=owner.id, season=league.season, total_points=42
            ),
            SeasonResult(
                league_id=league.id, user_id=challenger.id, season=league.season, total_points=9
            ),
        ]
    )
    for week_number, users in ((1, [owner, challenger]), (2, [owner])):
        week, _ = _week_and_games(db_session, league, week_number)
        for user in users:
            _submit(db_session, user=user, week=week)
        db_session.add_all(
            [
                WeeklyResult(
                    league_id=league.id,
                    week_id=week.id,
                    user_id=user.id,
                    total_points=10,
                    correct_picks=1,
                    incorrect_picks=0,
                    weekly_rank=1,
                )
                for user in users
            ]
        )

    result = leaderboard_service.get_season_standings(db_session, league=league)

    weeks_played = {m.member_name: m.weeks_played for m in result.standings}
    assert weeks_played == {"Owner": 2, "Challenger": 1}


def test_season_standings_weeks_played_only_counts_complete_picks(db_session: Session) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    db_session.add_all(
        [
            SeasonResult(league_id=league.id, user_id=user.id, season=league.season)
            for user in (owner, challenger)
        ]
    )
    week_one, games_one = _week_and_games(db_session, league, 1)
    week_two, games_two = _week_and_games(db_session, league, 2)
    # Scoring writes a weekly result for every member, picks or not.
    for week in (week_one, week_two):
        db_session.add_all(
            [
                WeeklyResult(
                    league_id=league.id,
                    week_id=week.id,
                    user_id=user.id,
                    total_points=week.week_number * 10,
                    correct_picks=1,
                    incorrect_picks=1,
                )
                for user in (owner, challenger)
            ]
        )
    # Week 1: the owner pressed Submit; the challenger never did, but saved a complete card.
    _submit(db_session, user=owner, week=week_one)
    db_session.add_all(
        [
            Pick(
                user_id=challenger.id,
                game_id=game.id,
                picked_team=game.home_team,
                confidence_value=value,
            )
            for value, game in enumerate(games_one, start=1)
        ]
    )
    # Week 2: the owner saved only one of two games, and the challenger picked nothing.
    db_session.add(
        Pick(
            user_id=owner.id,
            game_id=games_two[0].id,
            picked_team=games_two[0].home_team,
            confidence_value=2,
        )
    )
    db_session.flush()

    result = leaderboard_service.get_season_standings(db_session, league=league)

    by_name = {m.member_name: m for m in result.standings}
    assert {name: m.weeks_played for name, m in by_name.items()} == {
        "Owner": 1,
        "Challenger": 1,
    }
    # Only the points from weeks played feed the average per week.
    assert {name: m.weeks_played_points for name, m in by_name.items()} == {
        "Owner": 10,
        "Challenger": 10,
    }
    # The pick record still covers every finished week.
    assert by_name["Owner"].correct_picks == 2
    assert by_name["Owner"].incorrect_picks == 2


def _breakdown_fixture(db: Session) -> tuple[League, User, User, User]:
    owner = _user(db, "Owner")
    league = _league(db, owner)
    challenger = _user(db, "Challenger")
    outsider = _user(db, "Outsider")
    db.add_all(
        [
            LeagueMember(league_id=league.id, user_id=owner.id, role=LeagueRole.OWNER),
            LeagueMember(league_id=league.id, user_id=challenger.id, role=LeagueRole.MEMBER),
        ]
    )
    week, games = _week_and_games(db, league, 2)
    db.add_all(
        [
            Pick(
                user_id=owner.id,
                game_id=games[0].id,
                picked_team="KC",
                confidence_value=1,
                locked_at=games[0].kickoff_time,
                points_earned=12,
            ),
            Pick(
                user_id=owner.id,
                game_id=games[1].id,
                picked_team="GB",
                confidence_value=1,
                locked_at=games[1].kickoff_time,
                points_earned=0,
            ),
            Pick(
                user_id=challenger.id,
                game_id=games[0].id,
                picked_team="KC",
                confidence_value=2,
                locked_at=games[0].kickoff_time,
                points_earned=12,
            ),
            Pick(
                user_id=outsider.id,
                game_id=games[0].id,
                picked_team="KC",
                confidence_value=2,
                locked_at=games[0].kickoff_time,
                points_earned=12,
            ),
        ]
    )
    db.flush()
    return league, owner, challenger, outsider


def test_pick_breakdown_counts_distinct_members_and_excludes_outsiders(
    db_session: Session,
) -> None:
    league, owner, challenger, outsider = _breakdown_fixture(db_session)

    result = leaderboard_service.get_pick_breakdown(db_session, league=league, viewer_id=owner.id)

    assert len(result.weeks) == 1
    assert result.weeks[0].week_number == 2
    assert len(result.weeks[0].games) == 2
    first_game = result.weeks[0].games[0]
    assert (first_game.away_team, first_game.home_team) == ("BUF", "KC")
    assert first_game.median_confidence == 1.5
    assert [(count.team, count.user_count) for count in first_game.team_counts] == [
        ("BUF", 0),
        ("KC", 2),
    ]
    second_game = result.weeks[0].games[1]
    assert second_game.median_confidence == 1.0
    assert [(count.team, count.user_count) for count in second_game.team_counts] == [
        ("GB", 1),
        ("CHI", 0),
    ]
    assert outsider.id not in {owner.id, challenger.id}


def test_get_game_picks_returns_league_members_only_for_completed_weeks(
    db_session: Session,
) -> None:
    league, owner, challenger, outsider = _breakdown_fixture(db_session)
    game = (
        db_session.query(NflGame)
        .join(NflWeek, NflGame.week_id == NflWeek.id)
        .filter(NflWeek.season == league.season, NflWeek.week_number == 2)
        .order_by(NflGame.kickoff_time)
        .first()
    )
    assert game is not None

    result = leaderboard_service.get_game_picks(
        db_session, league=league, viewer_id=owner.id, game_id=game.id
    )

    assert result.away_team == "BUF"
    assert result.home_team == "KC"
    member_names = {p.member_name for p in result.picks}
    assert member_names == {"Owner", "Challenger"}
    assert outsider.display_name not in member_names
    owner_pick = next(p for p in result.picks if p.member_name == "Owner")
    assert owner_pick.team == "KC"
    assert owner_pick.confidence == 1
    assert owner_pick.is_correct is True


def test_get_game_picks_not_found_for_incomplete_week(db_session: Session) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    db_session.add(LeagueMember(league_id=league.id, user_id=owner.id, role=LeagueRole.OWNER))
    week = NflWeek(
        season=league.season,
        week_number=9,
        start_date=datetime(2030, 11, 1, tzinfo=timezone.utc),
        end_date=datetime(2030, 11, 8, tzinfo=timezone.utc),
        status=WeekStatus.REGULAR,
    )
    db_session.add(week)
    db_session.flush()
    game = NflGame(
        week_id=week.id,
        espn_game_id=f"leaderboard-test-{uuid.uuid4().hex}",
        kickoff_time=week.start_date,
        away_team="BUF",
        home_team="KC",
        game_status=GameStatus.SCHEDULED,
    )
    db_session.add(game)
    db_session.flush()

    with pytest.raises(NotFoundError):
        leaderboard_service.get_game_picks(
            db_session, league=league, viewer_id=owner.id, game_id=game.id
        )


def test_pick_breakdown_includes_started_week_but_not_future_week(db_session: Session) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    db_session.add(LeagueMember(league_id=league.id, user_id=owner.id, role=LeagueRole.OWNER))
    started, _ = _night_week(db_session, league, 3, sunday=date(2026, 9, 20), final=False)
    future, future_games = _night_week(db_session, league, 4, sunday=date(2030, 9, 15), final=False)

    result = leaderboard_service.get_pick_breakdown(db_session, league=league, viewer_id=owner.id)

    assert [week.week_number for week in result.weeks] == [started.week_number]
    with pytest.raises(NotFoundError):
        leaderboard_service.get_game_picks(
            db_session, league=league, viewer_id=owner.id, game_id=future_games[0].id
        )


def test_pick_breakdown_includes_completed_weeks_without_picks(db_session: Session) -> None:
    league, owner, _, _ = _breakdown_fixture(db_session)
    empty_week = NflWeek(
        season=league.season,
        week_number=3,
        start_date=datetime(2026, 9, 1, tzinfo=timezone.utc),
        end_date=datetime(2026, 9, 7, tzinfo=timezone.utc),
        status=WeekStatus.COMPLETE,
    )
    db_session.add(empty_week)
    db_session.flush()

    result = leaderboard_service.get_pick_breakdown(db_session, league=league, viewer_id=owner.id)

    assert [week.week_number for week in result.weeks] == [2, 3]
    assert result.weeks[1].games == []


def test_pick_breakdown_requires_active_league_membership(db_session: Session) -> None:
    league, _, _, outsider = _breakdown_fixture(db_session)

    with pytest.raises(NotFoundError, match="You are not a member of the active league"):
        leaderboard_service.get_pick_breakdown(db_session, league=league, viewer_id=outsider.id)


def test_leaderboard_weeks_lists_started_but_unfinished_weeks_only_when_asked(
    db_session: Session,
) -> None:
    from app.api.leaderboard import get_completed_weeks

    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    finished, _ = _night_week(db_session, league, 2, sunday=date(2026, 9, 13), final=True)
    stuck, _ = _night_week(db_session, league, 3, sunday=date(2026, 9, 20), final=False)
    future, _ = _night_week(db_session, league, 4, sunday=date(2030, 9, 15), final=False)

    def weeks(include_started: bool) -> list[int]:
        response = get_completed_weeks(
            include_started=include_started,
            league_member=(league, None),  # type: ignore[arg-type]
            db=db_session,
        )
        return [week["weekNumber"] for week in response["data"]]

    assert weeks(False) == [finished.week_number]
    assert weeks(True) == [finished.week_number, stuck.week_number]
    assert future.week_number not in weeks(True)


def test_outcome_scenarios_break_ties_by_lowest_missed_confidence(db_session: Session) -> None:
    owner = _user(db_session, "Owner")
    league = _league(db_session, owner)
    owner, challenger = _members(db_session, league)
    week, games = _night_week(db_session, league, 8, sunday=date(2026, 9, 13), final=False)
    for user in (owner, challenger):
        _submit(db_session, user=user, week=week)
    db_session.add_all(
        [
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=owner.id,
                total_points=10,
                correct_picks=2,
                highest_confidence_loss=10,
            ),
            WeeklyResult(
                league_id=league.id,
                week_id=week.id,
                user_id=challenger.id,
                total_points=10,
                correct_picks=2,
                highest_confidence_loss=8,
            ),
        ]
    )
    db_session.flush()
    results = leaderboard_service.weekly_result_repository.list_by_league_and_week(
        db_session, league_id=league.id, week_id=week.id
    )

    scenarios = leaderboard_service._outcome_scenarios(
        results=results, games=[games[1], games[3]], picks=[]
    )

    # Same points and correct picks: the lower worst miss (8 vs 10) ranks first, no tie.
    assert scenarios[0].first_place == ["Challenger"]
    assert scenarios[0].second_place == ["Owner"]


def _what_if(
    db: Session, league: League, winners: dict[str, str]
) -> dict[str, tuple[int, int, int]]:
    """(points, rank, baseline rank) by member for the _impact_week games, keyed by away team."""
    games = {
        game.away_team: game
        for game in db.query(NflGame).join(NflWeek).filter(NflWeek.week_number == 7).all()
    }
    result = leaderboard_service.get_what_if(
        db,
        league=league,
        week_number=7,
        winners={games[away].id: team for away, team in winners.items()},
    )
    return {m.member_name: (m.points, m.rank, m.baseline_rank) for m in result.standings}


def test_what_if_with_no_winners_matches_the_baseline(db_session: Session) -> None:
    league = _impact_week(db_session, kickoff=datetime(2026, 10, 15, tzinfo=timezone.utc))

    result = leaderboard_service.get_what_if(db_session, league=league, week_number=7, winners={})

    assert [(g.away_team, g.status, g.is_impactful) for g in result.games] == [
        ("BUF", "live", True),
        ("GB", "live", False),
    ]
    assert {m.member_name: (m.points, m.rank, m.baseline_rank) for m in result.standings} == {
        "P": (20, 1, 1),
        "Q": (19, 2, 2),
        "S": (12, 3, 3),
        "R": (10, 4, 4),
    }


def test_what_if_one_winner_moves_members(db_session: Session) -> None:
    league = _impact_week(db_session, kickoff=datetime(2026, 10, 15, tzinfo=timezone.utc))

    standings = _what_if(db_session, league, {"BUF": "BUF"})

    assert standings["R"] == (15, 3, 4)
    assert standings["S"] == (12, 4, 3)


def test_what_if_applies_several_winners_at_once(db_session: Session) -> None:
    league = _impact_week(db_session, kickoff=datetime(2026, 10, 15, tzinfo=timezone.utc))
    q = db_session.query(User).filter(User.display_name == "Q").one()
    game2 = db_session.query(NflGame).filter(NflGame.away_team == "GB").one()
    db_session.add(
        Pick(
            user_id=q.id,
            game_id=game2.id,
            picked_team="GB",
            confidence_value=3,
            locked_at=game2.kickoff_time,
        )
    )
    db_session.flush()

    standings = _what_if(db_session, league, {"BUF": "KC", "GB": "GB"})

    assert standings["Q"] == (22, 1, 2)
    assert standings["P"] == (20, 2, 1)
    assert standings["S"] == (17, 3, 3)


def test_what_if_tied_members_share_a_rank(db_session: Session) -> None:
    league = _impact_week(db_session, kickoff=datetime(2026, 10, 15, tzinfo=timezone.utc))
    r = db_session.query(User).filter(User.display_name == "R").one()
    result_r = db_session.query(WeeklyResult).filter(WeeklyResult.user_id == r.id).one()
    # BUF winning lifts R to 12, level with S on points, correct picks and worst miss (5).
    result_r.total_points, result_r.correct_picks, result_r.highest_confidence_loss = 7, 0, 5
    db_session.flush()

    standings = _what_if(db_session, league, {"BUF": "BUF"})

    assert standings["R"][:2] == (12, 3)
    assert standings["S"][:2] == (12, 3)


def test_what_if_ignores_games_that_went_final(db_session: Session) -> None:
    league = _impact_week(db_session, kickoff=datetime(2026, 10, 15, tzinfo=timezone.utc))
    for game in db_session.query(NflGame).filter(NflGame.away_team.in_(("BUF", "GB"))).all():
        game.game_status, game.winning_team = GameStatus.FINAL, game.home_team
    db_session.flush()

    result = leaderboard_service.get_what_if(
        db_session,
        league=league,
        week_number=7,
        winners={db_session.query(NflGame).filter(NflGame.away_team == "BUF").one().id: "BUF"},
    )

    assert result.games == []
    assert all(m.rank == m.baseline_rank for m in result.standings)


def test_what_if_rejects_a_team_not_in_the_game(db_session: Session) -> None:
    league = _impact_week(db_session, kickoff=datetime(2026, 10, 15, tzinfo=timezone.utc))

    with pytest.raises(ValidationError):
        _what_if(db_session, league, {"BUF": "CHI"})
    with pytest.raises(ValidationError):
        leaderboard_service.get_what_if(
            db_session, league=league, week_number=7, winners={uuid.uuid4(): "KC"}
        )


def test_what_if_is_hidden_until_picks_are_revealed(db_session: Session) -> None:
    league = _impact_week(db_session, kickoff=datetime.now(timezone.utc) + timedelta(days=2))

    with pytest.raises(NotFoundError):
        leaderboard_service.get_what_if(db_session, league=league, week_number=7, winners={})
