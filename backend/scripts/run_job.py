"""Run one recurring NFL Confidence job manually."""

import argparse

from app.jobs.nfl_schedule import lock_expired_picks, run_current_week_sync, send_weekly_reminders
from app.jobs.season_wrapped import send_season_wrapped_emails


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "job",
        choices=("lock", "sync", "reminders", "wrapped-emails"),
        help="Job to run: lock picks, sync scores, send reminders, or season wrapped emails.",
    )
    parser.add_argument(
        "--send",
        action="store_true",
        help="wrapped-emails only: actually send. Without it, only counts who would get one.",
    )
    args = parser.parse_args()

    if args.job == "lock":
        result = lock_expired_picks()
        print(f"Locked {result} picks.")
    elif args.job == "sync":
        result = run_current_week_sync()
        print(f"Imported {result} games during the current-week sync.")
    elif args.job == "reminders":
        result = send_weekly_reminders()
        print(f"Sent {result} weekly reminders.")
    else:
        run = send_season_wrapped_emails(send=args.send)
        if run.reason:
            print(f"No season wrapped emails: {run.reason}")
        elif args.send:
            print(f"Sent {run.sent} season wrapped emails ({run.already_sent} already sent).")
        else:
            print(
                f"Dry run: {run.ready} season wrapped emails would go out "
                f"({run.already_sent} already sent). Add --send to send them."
            )


if __name__ == "__main__":
    main()
