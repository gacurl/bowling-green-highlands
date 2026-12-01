export const RESERVATION_FIELD_MESSAGES = {
  guestName: "Enter your name.",
  guestEmail: "Enter a valid email address, such as name@example.com.",
  phone: "Enter your phone number.",
  eventType: "Choose an event type from the list.",
  requestedDate: "Choose a valid date.",
  arrival: "Choose an arrival time for your selected date.",
  preferredTime: "Enter a start time in 15-minute increments.",
} as const;

export type ReserveErrorCode =
  | "arrival"
  | "configuration"
  | "delivery"
  | "persistence"
  | "validation";

export type OperationalMessage = {
  title: string;
  body: string;
};

export function getReserveErrorMessage(
  error: string | undefined,
): OperationalMessage | null {
  switch (error) {
    case "arrival":
      return {
        title: "That arrival is no longer available.",
        body: "Choose a date and time from the current availability.",
      };
    case "configuration":
      return {
        title: "The request could not be sent.",
        body: "Your request was not saved. Please contact us directly so we can help.",
      };
    case "delivery":
      return {
        title: "The request was saved, but the email could not be sent.",
        body: "Please contact us directly so we can follow up on the saved request.",
      };
    case "persistence":
      return {
        title: "The request could not be saved.",
        body: "Please try again. If it still does not work, contact us directly.",
      };
    case "validation":
      return {
        title: "The request could not be sent.",
        body: "Check your name, email, and selected time, then try again.",
      };
    default:
      return null;
  }
}

export function getAdminLoginErrorMessage(error: string | undefined) {
  if (error === "invalid_password") {
    return "Password did not match. Try again.";
  }

  if (error === "not_configured") {
    return "Admin login is not ready. Ask the site operator to check setup.";
  }

  if (error === "session_invalid") {
    return "Your Admin session is no longer valid. Sign in again.";
  }

  if (error === "credential_unavailable") {
    return "Admin password access is unavailable. Ask the site operator to check setup.";
  }

  if (error === "setup_session_invalid") {
    return "First-time password setup is no longer available. Sign in again.";
  }

  if (error === "recovery_session_invalid") {
    return "Recovery password reset is no longer available. Sign in again.";
  }

  return null;
}

export function getAdminLoginStatusMessage(changed: string | undefined) {
  if (changed === "1") {
    return "Password changed. Sign in again with your new password.";
  }

  if (changed === "setup") {
    return "Admin password set. Sign in with your new password.";
  }

  if (changed === "recovery") {
    return "Owner password reset. Disable recovery mode and restart the application before normal sign-in.";
  }

  return null;
}

export function getAdminPasswordRecoveryErrorMessage(
  error: string | undefined,
) {
  switch (error) {
    case "confirmation_mismatch":
      return "New password and confirmation must match. No change was made.";
    case "invalid_new_password":
      return "Enter a new password that is not blank and has no spaces at the beginning or end.";
    case "persistence_failed":
      return "Owner password could not be reset. No credential change was saved. Try again.";
    default:
      return null;
  }
}

export function getAdminPasswordSetupErrorMessage(error: string | undefined) {
  switch (error) {
    case "confirmation_mismatch":
      return "New password and confirmation must match. No password was set.";
    case "invalid_new_password":
      return "Enter a password that is not blank and has no spaces at the beginning or end.";
    case "persistence_failed":
      return "Admin password could not be set. Try again.";
    default:
      return null;
  }
}

export function getAdminPasswordChangeErrorMessage(error: string | undefined) {
  switch (error) {
    case "incorrect_current_password":
      return "Current password did not match. No change was made.";
    case "confirmation_mismatch":
      return "New password and confirmation must match. No change was made.";
    case "invalid_new_password":
      return "Enter a new password that is not blank and has no spaces at the beginning or end.";
    case "persistence_failed":
      return "Password could not be changed. Your current password still works. Try again.";
    case "owner_mode_required":
      return "Password changes are available only after signing in with the owner password during normal operation.";
    default:
      return null;
  }
}

export function getAdminActionErrorMessage(
  error: string | undefined,
): OperationalMessage | null {
  switch (error) {
    case "request_not_found":
      return {
        title: "That request could not be found.",
        body: "Return to the request list and try again.",
      };
    case "availability_load":
      return {
        title: "Availability could not be loaded.",
        body: "Refresh the page before changing dates. If it repeats, check the saved availability records.",
      };
    case "requests_load":
      return {
        title: "Reservation requests could not be loaded.",
        body: "Refresh the page before reviewing requests. Availability controls are still shown if they loaded.",
      };
    default:
      return null;
  }
}

export function getRequestStatusErrorMessage(
  error: string | undefined,
): OperationalMessage | null {
  switch (error) {
    case "action_failed":
      return {
        title: "The request status could not be saved.",
        body: "No status change was saved. Go back to admin, refresh, and try again.",
      };
    case "invalid_status":
      return {
        title: "The request status could not be saved.",
        body: "Use one of the available actions and try again.",
      };
    case "invalid_transition":
      return {
        title: "This request status is already set.",
        body: "No status change was saved. Go back to admin to review the current request list.",
      };
    case "offer_changed":
      return {
        title: "The original arrival is no longer offered.",
        body: "Restore the original arrival and duration, or decline and ask the guest to send a new request.",
      };
    case "slot_conflict":
      return {
        title: "Another accepted request overlaps this time.",
        body: "No status change was saved. Decline this request or review the overlapping accepted request first.",
      };
    case "session_duration_required":
      return {
        title: "Enter a session duration before accepting.",
        body: "No status change was saved. Enter the planned number of minutes and try again.",
      };
    case "invalid_session_duration":
      return {
        title: "Enter a valid session duration.",
        body: "No status change was saved. Use a whole number of minutes that ends by midnight, then try again.",
      };
    case "session_interval_unavailable":
      return {
        title: "This request cannot be accepted yet.",
        body: "No status change was saved because the request does not have a reliable date and start time.",
      };
    default:
      return null;
  }
}
