"""CRUD and queries for user confidence picks."""

import uuid

from sqlalchemy import distinct, func, or_, select
from sqlalchemy.orm import Session, joinedload

from app.models.enums import WeekStatus
from app.models.league_member import LeagueMember
from app.models.nfl_game import NflGame
from app.models.nfl_week import NflWeek
from app.models.pick import Pick
from app.models.user import User


def lock_user(db: Session, *, user_id: uuid.UUID) -> None:
    db.execute(select(User.id).where(User.id == user_id).with_for_update()).scalar_one()


def get_by_user_and_game(db: Session, *, user_id: uuid.UUID, game_id: uuid.UUID) -> Pick | None:
    return db.execute(
        select(Pick).where(Pick.user_id == user_id, Pick.game_id == game_id)
    ).scalar_one_or_none()


def list_by_user_and_week(db: Session, *, user_id: uuid.UUID, week_id: uuid.UUID) -> list[Pick]:
    return list(
        db.execute(
            select(Pick)
            .join(NflGame, Pick.game_id == NflGame.id)
            .where(Pick.user_id == user_id, NflGame.week_id == week_id)
            .order_by(Pick.confidence_value.desc())
        ).scalars()
    )


def list_by_week_and_users(
    db: Session, *, week_id: uuid.UUID, user_ids: set[uuid.UUID]
) -> list[Pick]:
    if not user_ids:
        return []
    return list(
        db.execute(
            select(Pick)
            .join(NflGame, Pick.game_id == NflGame.id)
            .where(NflGame.week_id == week_id, Pick.user_id.in_(user_ids))
        ).scalars()
    )


def count_voided_by_user_and_week(db: Session, *, user_id: uuid.UUID, week_id: uuid.UUID) -> int:
    return int(
        db.execute(
            select(func.count(Pick.id))
            .join(NflGame, Pick.game_id == NflGame.id)
            .where(
                Pick.user_id == user_id,
                NflGame.week_id == week_id,
                Pick.voided_at.is_not(None),
            )
        ).scalar_one()
    )


def count_active_by_user_and_week(db: Session, *, user_id: uuid.UUID, week_id: uuid.UUID) -> int:
    return int(
        db.execute(
            select(func.count(Pick.id))
            .join(NflGame, Pick.game_id == NflGame.id)
            .where(
                Pick.user_id == user_id,
                NflGame.week_id == week_id,
                Pick.voided_at.is_(None),
            )
        ).scalar_one()
    )


def list_complete_user_ids_for_week(
    db: Session, *, week_id: uuid.UUID, game_count: int, max_value: int | None = None
) -> set[uuid.UUID]:
    """Users whose active picks cover every game with distinct confidences.

    By default the values must be exactly 1..game_count. With `max_value` (a playoff round)
    they may be any distinct values from 1 to max_value; using each one only once across
    the rounds is enforced when picks are saved.
    """
    if game_count <= 0:
        return set()
    value_range = (
        (func.min(Pick.confidence_value) == 1, func.max(Pick.confidence_value) == game_count)
        if max_value is None
        else (func.min(Pick.confidence_value) >= 1, func.max(Pick.confidence_value) <= max_value)
    )
    rows = db.execute(
        select(Pick.user_id)
        .join(NflGame, Pick.game_id == NflGame.id)
        .where(NflGame.week_id == week_id, Pick.voided_at.is_(None))
        .group_by(Pick.user_id)
        .having(
            func.count(distinct(Pick.game_id)) == game_count,
            func.count(distinct(Pick.confidence_value)) == game_count,
            *value_range,
        )
    ).scalars()
    return set(rows)


def list_active_in_weeks(
    db: Session,
    *,
    season: int,
    week_numbers: tuple[int, ...],
    user_id: uuid.UUID | None = None,
    exclude_week_id: uuid.UUID | None = None,
) -> list[Pick]:
    """Non-voided picks in the given weeks of a season, with their game and week loaded."""
    query = (
        select(Pick)
        .join(NflGame, Pick.game_id == NflGame.id)
        .join(NflWeek, NflGame.week_id == NflWeek.id)
        .where(
            NflWeek.season == season,
            NflWeek.week_number.in_(week_numbers),
            Pick.voided_at.is_(None),
        )
        .options(joinedload(Pick.game).joinedload(NflGame.week))
    )
    if user_id is not None:
        query = query.where(Pick.user_id == user_id)
    if exclude_week_id is not None:
        query = query.where(NflWeek.id != exclude_week_id)
    return list(db.execute(query).scalars().unique())


def list_in_weeks(db: Session, *, season: int, week_numbers: tuple[int, ...]) -> list[Pick]:
    """Every pick, voided or not, in the given weeks of a season, with game and week loaded."""
    return list(
        db.execute(
            select(Pick)
            .join(NflGame, Pick.game_id == NflGame.id)
            .join(NflWeek, NflGame.week_id == NflWeek.id)
            .where(NflWeek.season == season, NflWeek.week_number.in_(week_numbers))
            .options(joinedload(Pick.game).joinedload(NflGame.week))
        )
        .scalars()
        .unique()
    )


def list_by_user_and_history_season(
    db: Session,
    *,
    user_id: uuid.UUID,
    league_id: uuid.UUID,
    season: int,
    current_week_id: uuid.UUID | None = None,
) -> list[Pick]:
    week_filter = NflWeek.status == WeekStatus.COMPLETE
    if current_week_id is not None:
        week_filter = or_(week_filter, NflWeek.id == current_week_id)
    return list(
        db.execute(
            select(Pick)
            .join(NflGame, Pick.game_id == NflGame.id)
            .join(NflWeek, NflGame.week_id == NflWeek.id)
            .join(LeagueMember, LeagueMember.user_id == Pick.user_id)
            .where(
                Pick.user_id == user_id,
                LeagueMember.league_id == league_id,
                NflWeek.season == season,
                week_filter,
            )
            .options(joinedload(Pick.game).joinedload(NflGame.week))
            .order_by(NflWeek.week_number, NflGame.kickoff_time)
        ).scalars()
    )


def create(
    db: Session,
    *,
    user_id: uuid.UUID,
    game_id: uuid.UUID,
    picked_team: str,
    confidence_value: int,
) -> Pick:
    pick = Pick(
        user_id=user_id,
        game_id=game_id,
        picked_team=picked_team,
        confidence_value=confidence_value,
    )
    db.add(pick)
    db.flush()
    return pick
