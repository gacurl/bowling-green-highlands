import Link from "next/link";
import { notFound } from "next/navigation";
import { PageShell } from "../../../components/page-shell";
import { getCheckoutReadiness } from "../../../lib/checkout-session";
import { getRequestStatusErrorMessage } from "../../../lib/operational-error-messages";
import { toReservationRequestDetailItem } from "../../../lib/reservation-request-detail";
import {
  getReservationRequestStatusBadgeClass,
  getReservationRequestStatusLabel,
} from "../../../lib/reservation-request-status";
import {
  getPendingRequestAcceptanceAvailability,
  readReservationRequests,
} from "../../../lib/reservation-requests";
import { getStripeCheckoutConfig } from "../../../lib/stripe-config";

type RequestDetailPageProps = {
  params: Promise<{ requestId: string }>;
  searchParams?: Promise<{ error?: string }>;
};

export default async function RequestDetailPage({
  params,
  searchParams,
}: RequestDetailPageProps) {
  const { requestId } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : {};
  const errorMessage = getRequestStatusErrorMessage(resolvedSearchParams.error);
  const reservationRequests = await readReservationRequests();
  const request = reservationRequests.find((record) => record.id === requestId);
  const checkoutReadiness = getCheckoutReadiness({
    appUrl: process.env.NEXT_PUBLIC_APP_URL,
    hasStripeConfig: getStripeCheckoutConfig() !== null,
  });
  const requestDetail = toReservationRequestDetailItem(
    reservationRequests,
    requestId,
    checkoutReadiness,
  );

  if (!request || !requestDetail) {
    notFound();
  }

  const availability = await getPendingRequestAcceptanceAvailability(request);
  const acceptanceIssue = getRequestStatusErrorMessage(availability);
  const canAccept = requestDetail.canAccept && !acceptanceIssue;

  return (
    <PageShell
      eyebrow="Operator Area"
      title="Reservation request"
      description={
        requestDetail.status === "pending"
          ? acceptanceIssue
            ? "Review the original request and resolve the availability issue."
            : requestDetail.canAccept
              ? "Review this pending request and choose one action."
              : "Review this pending request. It needs a reliable date and start time before it can be accepted."
          : "Request details. This request status is already set."
      }
      action={
        <div className="flex flex-wrap gap-3">
          <form action="/admin/logout" method="post">
            <button
              type="submit"
              className="inline-flex min-h-11 w-full items-center justify-center rounded-full border border-[#CFC3AE] bg-[#FDF8EF] px-6 py-3 text-sm font-medium text-[#2B2922] transition-colors hover:bg-[#F6F0E6] sm:w-auto"
            >
              Log out
            </button>
          </form>
          <Link
            href="/admin"
            className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-[#2F4A35] px-6 py-3 text-sm font-medium text-[#FFF8EA] transition-colors hover:bg-[#B86748] sm:w-auto"
          >
            Back to admin
          </Link>
        </div>
      }
    >
      <article className="rounded-3xl border border-[#D8CDBA] bg-[#FDF8EF] p-4 shadow-sm sm:p-6">
        {requestDetail.status === "pending" ? (
          <p className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
            {acceptanceIssue ? (
              <>
                <span className="block">{acceptanceIssue.title}</span>
                <span>{acceptanceIssue.body}</span>
              </>
            ) : requestDetail.canAccept
              ? "Needs action: accept or decline this request."
              : "Needs action: this request cannot be accepted without a reliable date and start time."}
          </p>
        ) : null}
        <dl className="space-y-3 text-sm text-[#4F4B3F]">
          <div>
            <dt className="font-medium text-[#2B2922]">Submitted</dt>
            <dd>{requestDetail.createdAtLabel}</dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Status</dt>
            <dd>
              <span
                className={`inline-flex rounded-full border px-3 py-1 text-xs font-medium ${getReservationRequestStatusBadgeClass(requestDetail.status)}`}
              >
                {getReservationRequestStatusLabel(requestDetail.status)}
              </span>
            </dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Status updated</dt>
            <dd>{requestDetail.statusUpdatedAtLabel ?? "Not available"}</dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Payment status</dt>
            <dd>{requestDetail.paymentStatusLabel}</dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Name</dt>
            <dd>{requestDetail.guestName}</dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Email</dt>
            <dd>{requestDetail.guestEmail}</dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Event type</dt>
            <dd>{requestDetail.eventTypeLabel}</dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Requested date and time</dt>
            <dd>{requestDetail.requestedSlotLabel}</dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Session duration</dt>
            <dd>{requestDetail.sessionDurationLabel}</dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Notes</dt>
            <dd>{requestDetail.requestNotes || "None provided"}</dd>
          </div>
          <div>
            <dt className="font-medium text-[#2B2922]">Request ID</dt>
            <dd>{requestDetail.id}</dd>
          </div>
        </dl>
        {errorMessage && resolvedSearchParams.error !== availability ? (
          <p
            role="alert"
            className="mt-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            <span className="block font-medium">{errorMessage.title}</span>
            <span>{errorMessage.body}</span>
          </p>
        ) : null}
        {requestDetail.publicPaymentUrl ? (
          <div className="mt-6 rounded-2xl border border-[#CFC3AE] bg-[#F6F0E6] px-4 py-3 text-sm text-[#4F4B3F]">
            <p className="font-medium text-[#2B2922]">
              Send this payment link to the customer.
            </p>
            <Link
              href={requestDetail.publicPaymentUrl}
              className="mt-2 inline-flex break-all font-semibold text-[#2F4A35] underline underline-offset-4"
            >
              {requestDetail.publicPaymentUrl}
            </Link>
          </div>
        ) : requestDetail.status === "accepted" ? (
          <p className="mt-6 rounded-2xl border border-[#CFC3AE] bg-[#F6F0E6] px-4 py-3 text-sm text-[#4F4B3F]">
            {requestDetail.paymentStatusLabel === "Paid"
              ? "Payment is already marked paid. No payment link is needed."
              : "A secure payment link is not available. Check the payment configuration before contacting the customer."}
          </p>
        ) : null}
        {requestDetail.status === "pending" ? (
          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
            {canAccept ? (
              <form
                action={`/admin/requests/${requestDetail.id}/status`}
                method="post"
                className="flex w-full flex-col gap-3 sm:w-auto"
              >
                {requestDetail.requiresDurationForAcceptance ? (
                  <div className="grid gap-2">
                    <label
                      htmlFor="session-duration-minutes"
                      className="text-sm font-medium text-[#2B2922]"
                    >
                      Session duration (minutes)
                    </label>
                    <input
                      id="session-duration-minutes"
                      name="sessionDurationMinutes"
                      type="number"
                      min={1}
                      max={requestDetail.maximumSessionDurationMinutes ?? undefined}
                      step={1}
                      required
                      inputMode="numeric"
                      className="min-h-11 w-full rounded-xl border border-[#CFC3AE] bg-white px-3 py-2 text-base text-[#2B2922] sm:w-48"
                    />
                  </div>
                ) : null}
                <button
                  type="submit"
                  name="status"
                  value="accepted"
                  className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-[#2F4A35] px-5 py-2 text-sm font-medium text-[#FFF8EA] transition-colors hover:bg-[#B86748] sm:w-auto"
                >
                  Accept request
                </button>
              </form>
            ) : !acceptanceIssue ? (
              <p className="w-full rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                Acceptance is unavailable because this request does not have a
                reliable date and start time.
              </p>
            ) : null}
            <form
              action={`/admin/requests/${requestDetail.id}/status`}
              method="post"
            >
              <button
                type="submit"
                name="status"
                value="declined"
                className="inline-flex min-h-11 w-full items-center justify-center rounded-full border border-stone-300 bg-stone-100 px-5 py-2 text-sm font-medium text-stone-800 transition-colors hover:bg-stone-200 sm:w-auto"
              >
                Decline request
              </button>
            </form>
          </div>
        ) : requestDetail.status === "declined" ? (
          <p className="mt-6 rounded-2xl border border-[#D8CDBA] bg-[#F6F0E6] px-4 py-3 text-sm text-[#4F4B3F]">
            This request is declined. No payment link is available.
          </p>
        ) : null}
      </article>
    </PageShell>
  );
}
