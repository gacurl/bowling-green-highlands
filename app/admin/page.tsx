import Link from "next/link";
import { isPublicArrivalSelectionEnabled } from "../../lib/arrival-cutover";
import type { OperatorAvailability } from "../../lib/operator-availability";
import { readOperatorAvailability } from "../../lib/operator-availability";
import { readReservationRequests } from "../lib/reservation-requests";
import { toReservationRequestListItems } from "../lib/reservation-request-list";
import { getAdminActionErrorMessage } from "../lib/operational-error-messages";
import {
  getReservationRequestStatusBadgeClass,
  getReservationRequestStatusLabel,
} from "../lib/reservation-request-status";
import { MonthCalendar } from "./month-calendar";
import { PageShell } from "../components/page-shell";

type AdminPageProps = {
  searchParams?: Promise<{ error?: string }>;
};

export default async function AdminPage({ searchParams }: AdminPageProps) {
  const resolvedSearchParams = searchParams ? await searchParams : {};
  const actionErrorMessage = getAdminActionErrorMessage(
    resolvedSearchParams.error,
  );
  const today = new Date();
  const todayIso = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0"),
  ].join("-");
  const [availabilityResult, reservationRequestsResult] = await Promise.allSettled([
    readOperatorAvailability(),
    readReservationRequests(),
  ]);
  const initialAvailability: OperatorAvailability | null =
    availabilityResult.status === "fulfilled" ? availabilityResult.value : null;
  const requestListItems =
    reservationRequestsResult.status === "fulfilled"
      ? toReservationRequestListItems(reservationRequestsResult.value)
      : [];
  const availabilityLoadError =
    availabilityResult.status === "rejected"
      ? getAdminActionErrorMessage("availability_load")
      : null;
  const requestsLoadError =
    reservationRequestsResult.status === "rejected"
      ? getAdminActionErrorMessage("requests_load")
      : null;
  const pendingCount = requestListItems.filter(
    (requestListItem) => requestListItem.status === "pending",
  ).length;

  return (
    <PageShell
      eyebrow="Operator Area"
      title="Set availability and review requests."
      description="Pick a date to set availability, then review pending requests."
      action={
        <div className="flex flex-wrap gap-3">
          <form action="/admin/logout" method="post">
            <button
              type="submit"
              className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#CFC3AE] bg-[#FDF8EF] px-6 py-3 text-sm font-medium text-[#2B2922] transition-colors hover:bg-[#F6F0E6]"
            >
              Log out
            </button>
          </form>
          <Link
            href="/admin/content"
            className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#CFC3AE] bg-[#FDF8EF] px-6 py-3 text-sm font-medium text-[#2B2922] transition-colors hover:bg-[#F6F0E6]"
          >
            Edit homepage content
          </Link>
          <Link
            href="/admin/password"
            className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#CFC3AE] bg-[#FDF8EF] px-6 py-3 text-sm font-medium text-[#2B2922] transition-colors hover:bg-[#F6F0E6]"
          >
            Change password
          </Link>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center justify-center rounded-full bg-[#2F4A35] px-6 py-3 text-sm font-medium text-[#FFF8EA] transition-colors hover:bg-[#B86748]"
          >
            Return to landing
          </Link>
        </div>
      }
    >
      <div className="space-y-4">
        {actionErrorMessage ? (
          <p
            role="alert"
            className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            <span className="block font-medium">{actionErrorMessage.title}</span>
            <span>{actionErrorMessage.body}</span>
          </p>
        ) : null}
        {availabilityLoadError ? (
          <p
            role="alert"
            className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            <span className="block font-medium">
              {availabilityLoadError.title}
            </span>
            <span>{availabilityLoadError.body}</span>
          </p>
        ) : null}
        {requestsLoadError ? (
          <p
            role="alert"
            className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            <span className="block font-medium">{requestsLoadError.title}</span>
            <span>{requestsLoadError.body}</span>
          </p>
        ) : null}
      </div>
      <details className="mt-6 rounded-3xl border border-[#D8CDBA] bg-[#FDF8EF] p-4 shadow-sm sm:p-6">
        <summary className="cursor-pointer list-none">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-[#2B2922] sm:text-xl">
                Reservation requests
              </h2>
              <p className="text-sm text-[#5F604E]">
                Pending requests need action. Accepted and declined are read-only.
              </p>
            </div>
            <div className="flex items-center gap-2 self-start sm:self-auto">
              <span className="rounded-full border border-[#CFC3AE] bg-[#F6F0E6] px-3 py-1 text-sm font-medium text-[#4F4B3F]">
                {requestListItems.length}
              </span>
              <span
                className={`rounded-full border px-3 py-1 text-sm font-semibold ${
                  pendingCount > 0
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : "border-[#CFC3AE] bg-[#F6F0E6] text-[#4F4B3F]"
                }`}
              >
                {pendingCount} pending
              </span>
            </div>
          </div>
        </summary>
        {reservationRequestsResult.status === "rejected" ? (
          <p className="mt-5 rounded-2xl border border-[#D8CDBA] bg-[#F6F0E6] px-4 py-3 text-sm text-[#5F604E]">
            Reservation requests are unavailable right now. Refresh before
            reviewing or changing request status.
          </p>
        ) : requestListItems.length === 0 ? (
          <p className="mt-5 rounded-2xl border border-[#D8CDBA] bg-[#F6F0E6] px-4 py-3 text-sm text-[#5F604E]">
            No reservation requests submitted yet.
          </p>
        ) : (
          <div className="mt-5 space-y-4">
            {requestListItems.map((requestListItem) => (
              <article
                key={requestListItem.id}
                className={`rounded-2xl border p-4 ${
                  requestListItem.status === "pending"
                    ? "border-amber-300 bg-amber-50/40"
                    : "border-[#D8CDBA] bg-[#F6F0E6]"
                }`}
              >
                <dl className="space-y-2 text-sm text-[#4F4B3F]">
                  <div>
                    <dt className="font-medium text-[#2B2922]">Submitted</dt>
                    <dd>{requestListItem.createdAtLabel}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-[#2B2922]">Status</dt>
                    <dd>
                      <span
                        className={`inline-flex rounded-full border px-3 py-1 text-xs font-medium ${getReservationRequestStatusBadgeClass(requestListItem.status)}`}
                      >
                        {getReservationRequestStatusLabel(requestListItem.status)}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium text-[#2B2922]">Name</dt>
                    <dd>{requestListItem.guestName}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-[#2B2922]">Email</dt>
                    <dd>{requestListItem.guestEmail}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-[#2B2922]">Event type</dt>
                    <dd>{requestListItem.eventTypeLabel}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-[#2B2922]">
                      Requested date and time
                    </dt>
                    <dd>{requestListItem.requestedSlotLabel}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-[#2B2922]">Notes</dt>
                    <dd>{requestListItem.requestNotes || "None provided"}</dd>
                  </div>
                </dl>
                <div className="mt-4">
                  <Link
                    href={`/admin/requests/${requestListItem.id}`}
                    className={`inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-2 ${
                      requestListItem.status === "pending"
                        ? "text-amber-900 hover:text-amber-800"
                        : "text-[#2F4A35] hover:text-[#465744]"
                    }`}
                  >
                    {requestListItem.status === "pending"
                      ? "Review request"
                      : "View request"}
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
      </details>
      {initialAvailability ? (
        <div className="mt-6">
          <MonthCalendar
            explicitMode={isPublicArrivalSelectionEnabled()}
            initialAvailability={initialAvailability}
            todayIso={todayIso}
          />
        </div>
      ) : null}
    </PageShell>
  );
}
