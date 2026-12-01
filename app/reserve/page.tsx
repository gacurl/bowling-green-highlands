import {
  getReserveDateOptions,
  PREFERRED_TIME_INCREMENT_MINUTES,
} from "../../lib/reserve-example-availability";
import {
  getPublicArrivalOptions,
  isPublicArrivalSelectionEnabled,
} from "../../lib/public-arrivals";
import { getConfirmationCookieSecret } from "../lib/confirmation-state";
import { ReservationForm } from "./reservation-form";
import { PageShell } from "../components/page-shell";

export const dynamic = "force-dynamic";

type ReservePageProps = {
  searchParams: Promise<{
    error?: string;
    fields?: string;
  }>;
};

function formatDateLabel(date: string) {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    weekday: "long",
    year: "numeric",
  }).format(new Date(`${date}T00:00:00`));
}

function formatTimeLabel(totalMinutes: number) {
  const hour = Math.floor(totalMinutes / 60) % 24;
  const minute = totalMinutes % 60;
  const hourLabel = hour % 12 || 12;
  const minuteLabel = String(minute).padStart(2, "0");
  const meridiem = hour < 12 ? "AM" : "PM";

  return `${hourLabel}:${minuteLabel} ${meridiem}`;
}

export default async function ReservePage({ searchParams }: ReservePageProps) {
  const params = await searchParams;
  const offeredArrivals = isPublicArrivalSelectionEnabled();
  const signingSecret = offeredArrivals ? getConfirmationCookieSecret() : null;
  const offeredDates = signingSecret ? await getPublicArrivalOptions(signingSecret) : [];
  const availableDates = offeredArrivals ? [] : await getReserveDateOptions();

  return (
    <PageShell
      eyebrow="Reservation Request"
      title="Check availability, then send a reservation request."
      description={offeredArrivals
        ? "Choose a date and arrival time, then send your request. We’ll review it before confirming."
        : "Pick an available date and preferred start time, then send your request. This is a request only."}
      action={
        <p className="text-sm text-[#5F604E]">
          We review requests and follow up directly.
        </p>
      }
    >
      <ReservationForm
        offeredDates={offeredArrivals ? offeredDates.map((day) => ({
          ...day, label: formatDateLabel(day.date),
        })) : null}
        legacyDates={availableDates.map((option) => ({
          date: option.date,
          label: formatDateLabel(option.date),
          window: `${formatTimeLabel(option.startMinute)} to ${formatTimeLabel(option.endMinute)}`,
        }))}
        preferredStepSeconds={PREFERRED_TIME_INCREMENT_MINUTES * 60}
        initialError={params.error}
        initialFields={params.fields}
      />
    </PageShell>
  );
}
