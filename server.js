
require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const sendTelegramNotification = require("./sendTelegram");

const app = express();

app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

const MOCKAPI_URL = process.env.MOCKAPI_URL;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const ADMIN_USER_ID = process.env.TELEGRAM_ADMIN_USER_ID;
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;

const PORT = process.env.PORT || 3000;

// --------------------------------------------------
// MOCKAPI HELPERS
// --------------------------------------------------

function mockApiCollectionUrl() {
    if (!MOCKAPI_URL) {
        throw new Error("MOCKAPI_URL is not configured.");
    }

    return MOCKAPI_URL.replace(/\/$/, "");
}

function mockApiRecordUrl(id) {
    return `${mockApiCollectionUrl()}/${encodeURIComponent(id)}`;
}

async function getApplication(id, token) {
    if (!id || !token) {
        const error = new Error("Application ID and token are required.");
        error.statusCode = 400;
        throw error;
    }

    const response = await fetch(mockApiRecordUrl(id));

    if (response.status === 404) {
        const error = new Error("Application not found.");
        error.statusCode = 404;
        throw error;
    }

    if (!response.ok) {
        throw new Error("Could not retrieve application from MockAPI.");
    }

    const application = await response.json();

    if (application.status_token !== token) {
        const error = new Error("Invalid application token.");
        error.statusCode = 403;
        throw error;
    }

    return application;
}

async function updateApplication(id, application, changes) {
    const response = await fetch(mockApiRecordUrl(id), {
        method: "PUT",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            ...application,
            ...changes
        })
    });

    if (!response.ok) {
        const details = await response.text();
        console.error("MockAPI update failed:", details);
        throw new Error("Could not update application in MockAPI.");
    }

    return response.json();
}

// --------------------------------------------------
// TELEGRAM HELPERS
// --------------------------------------------------

async function telegramRequest(method, body) {
    if (!BOT_TOKEN) {
        throw new Error("TELEGRAM_BOT_TOKEN is not configured.");
    }

    const response = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        }
    );

    const result = await response.json();

    if (!response.ok || !result.ok) {
        throw new Error(
            result.description || `Telegram ${method} failed.`
        );
    }

    return result;
}

async function notifyAdmin(applicationId, stage) {
    try {
        await sendTelegramNotification(
            String(applicationId),
            stage
        );

        return "sent";
    } catch (error) {
        console.error(
            `Telegram ${stage} notification failed:`,
            error.message
        );

        return "failed";
    }
}

// --------------------------------------------------
// ERROR HANDLER
// --------------------------------------------------

function sendError(res, error, fallback) {
    console.error(error.message);

    return res.status(error.statusCode || 500).json({
        ok: false,
        error: error.statusCode
            ? error.message
            : fallback
    });
}

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get("/health", (req, res) => {
    res.json({
        ok: true,
        service: "loan-demo-api"
    });
});

// --------------------------------------------------
// HOMEPAGE
// --------------------------------------------------

app.get("/", (req, res) => {
    res.sendFile(
        path.join(__dirname, "public", "index.html")
    );
});

// --------------------------------------------------
// FIRST SUBMISSION
// PERSONAL AND LOAN DETAILS
// --------------------------------------------------

app.post("/api/submit", async (req, res) => {
    try {
        if (!MOCKAPI_URL) {
            throw new Error("MOCKAPI_URL is not configured.");
        }

        const {
            full_name,
            phone_number,
            loan_amount_bwp,
            period_months,
            monthly_payment_bwp,
            total_repayment_bwp
        } = req.body;

        if (
            typeof full_name !== "string" ||
            !full_name.trim() ||
            typeof phone_number !== "string" ||
            !phone_number.trim() ||
            !Number.isFinite(Number(loan_amount_bwp)) ||
            Number(loan_amount_bwp) <= 0 ||
            !Number.isInteger(Number(period_months)) ||
            Number(period_months) <= 0
        ) {
            return res.status(400).json({
                ok: false,
                error: "Please provide valid application details."
            });
        }

        const now = new Date().toISOString();

        const statusToken = crypto
            .randomBytes(24)
            .toString("hex");

        const applicationData = {
            full_name: full_name.trim().slice(0, 120),
            phone_number: phone_number.trim().slice(0, 30),

            loan_amount_bwp: Number(loan_amount_bwp),
            period_months: Number(period_months),

            monthly_payment_bwp:
                Number(monthly_payment_bwp) || 0,

            total_repayment_bwp:
                Number(total_repayment_bwp) || 0,

            description: "",
            alternative_phone_number: "",

            status: "initial_pending",
            status_token: statusToken,

            created_at: now,
            initial_submitted_at: now,

            initial_decision: "",
            initial_decision_at: null,

            description_decision: "",
            description_submitted_at: null,
            description_decision_at: null,

            alternative_phone_updated_at: null
        };

        // SAVE A NEW RECORD TO MOCKAPI.
        const saveResponse = await fetch(
            mockApiCollectionUrl(),
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(applicationData)
            }
        );

        const responseText = await saveResponse.text();

        if (!saveResponse.ok) {
            console.error(
                "MockAPI save failed:",
                responseText
            );

            throw new Error(
                "MockAPI could not save the application."
            );
        }

        let savedApplication;

        try {
            savedApplication = JSON.parse(responseText);
        } catch {
            throw new Error(
                "MockAPI returned an invalid JSON response."
            );
        }

        const applicationId =
            savedApplication.id || savedApplication._id;

        if (!applicationId) {
            console.error(
                "MockAPI response:",
                savedApplication
            );

            return res.status(502).json({
                ok: false,
                error: "MockAPI did not return an application ID."
            });
        }

        // SEND FIRST REVIEW NOTIFICATION.
        const telegramNotification = await notifyAdmin(
            applicationId,
            "initial"
        );

        // RETURN THE ID AND TOKEN EXPECTED BY index.html.
        return res.status(201).json({
            ok: true,
            message: "Application submitted successfully.",
            id: String(applicationId),
            status: "initial_pending",
            status_token: statusToken,
            telegram_notification: telegramNotification
        });

    } catch (error) {
        return sendError(
            res,
            error,
            "Application submission failed."
        );
    }
});

// --------------------------------------------------
// FIRST REVIEW STATUS IS CHECKED BY approval.html
// --------------------------------------------------

// --------------------------------------------------
// SECOND SUBMISSION
// APPLICANT DESCRIPTION
// --------------------------------------------------

app.post("/api/description", async (req, res) => {
    try {
        const {
            id,
            token,
            description
        } = req.body;

        if (
            typeof description !== "string" ||
            description.trim().length < 10
        ) {
            return res.status(400).json({
                ok: false,
                error: "Please enter at least 10 characters."
            });
        }

        if (description.trim().length > 2000) {
            return res.status(400).json({
                ok: false,
                error: "Description must not exceed 2,000 characters."
            });
        }

        const application = await getApplication(id, token);

        // Only first-stage-approved applicants or
        // second-stage-rejected applicants can resubmit.
        if (
            ![
                "initial_approved",
                "description_rejected"
            ].includes(application.status)
        ) {
            return res.status(403).json({
                ok: false,
                error: "The description page is not available at this stage."
            });
        }

        const now = new Date().toISOString();

        // UPDATE THE EXISTING MOCKAPI RECORD.
        const updated = await updateApplication(
            id,
            application,
            {
                description: description.trim(),
                status: "description_pending",
                description_submitted_at: now,
                description_decision: "",
                description_decision_at: null
            }
        );

        // SEND SECOND REVIEW NOTIFICATION.
        const telegramNotification = await notifyAdmin(
            updated.id || id,
            "description"
        );

        return res.json({
            ok: true,
            message: "Description submitted for second review.",
            id: String(updated.id || id),
            status: "description_pending",
            telegram_notification: telegramNotification
        });

    } catch (error) {
        return sendError(
            res,
            error,
            "Unable to submit description."
        );
    }
});

// --------------------------------------------------
// ALTERNATIVE CONTACT NUMBER
// AVAILABLE AFTER BOTH APPROVALS
// --------------------------------------------------

// --------------------------------------------------
// ALTERNATIVE CONTACT NUMBER
// SAVED FOR MANUAL ADMIN REVIEW
// --------------------------------------------------

app.post("/api/alternative-phone", async (req, res) => {
    try {
        const {
            id,
            token,
            alternative_phone_number,
            consent
        } = req.body || {};

        if (consent !== true) {
            return res.status(400).json({
                ok: false,
                error: "Please confirm consent before submitting."
            });
        }

        if (typeof alternative_phone_number !== "string") {
            return res.status(400).json({
                ok: false,
                error: "Please enter an alternative phone number."
            });
        }

        // Preserve the number's original formatting.
        const alternativePhone = alternative_phone_number.trim();

        const digits = alternativePhone.replace(/\D/g, "");

        if (digits.length < 7 || digits.length > 15) {
            return res.status(400).json({
                ok: false,
                error: "Enter a valid phone number containing 7 to 15 digits."
            });
        }

        const application = await getApplication(id, token);

        if (application.status !== "approved") {
            return res.status(403).json({
                ok: false,
                error: "The description review must be approved first."
            });
        }

        const now = new Date().toISOString();

        const updated = await updateApplication(
            id,
            application,
            {
                alternative_phone_number: alternativePhone,
                alternative_phone_consent: true,
                alternative_phone_submitted_at: now,
                alternative_phone_review_status: "pending",
                alternative_phone_review_decision: "",
                alternative_phone_reviewed_at: null
            }
        );

        return res.json({
            ok: true,
            message: "Alternative contact number saved for administration review.",
            id: String(updated.id || id),
            review_status: "pending"
        });

    } catch (error) {
        return sendError(
            res,
            error,
            "Unable to save alternative phone number."
        );
    }
});

// --------------------------------------------------
// TELEGRAM ADMIN REVIEW WEBHOOK
// --------------------------------------------------

app.post("/api/telegram/webhook", async (req, res) => {
    try {
        const receivedSecret = req.get(
            "x-telegram-bot-api-secret-token"
        );

        if (
            !WEBHOOK_SECRET ||
            !receivedSecret ||
            receivedSecret !== WEBHOOK_SECRET
        ) {
            return res.sendStatus(401);
        }

        const callback = req.body.callback_query;

        if (!callback) {
            return res.sendStatus(200);
        }

        if (
            !BOT_TOKEN ||
            !MOCKAPI_URL ||
            !ADMIN_USER_ID ||
            !TELEGRAM_CHAT_ID
        ) {
            throw new Error(
                "Telegram webhook environment variables are missing."
            );
        }

        // VERIFY ADMINISTRATOR.
        if (
            String(callback.from.id) !==
            String(ADMIN_USER_ID)
        ) {
            await telegramRequest("answerCallbackQuery", {
                callback_query_id: callback.id,
                text: "You are not authorized to review this application.",
                show_alert: true
            });

            return res.sendStatus(200);
        }

        // VERIFY REVIEW CHAT.
        if (
            !callback.message ||
            String(callback.message.chat.id) !==
            String(TELEGRAM_CHAT_ID)
        ) {
            await telegramRequest("answerCallbackQuery", {
                callback_query_id: callback.id,
                text: "This is not the authorized review chat.",
                show_alert: true
            });

            return res.sendStatus(200);
        }

        // EXPECTED CALLBACK DATA:
        // approve:APPLICATION_ID:initial
        // reject:APPLICATION_ID:initial
        // approve:APPLICATION_ID:description
        // reject:APPLICATION_ID:description

        const [
            decision,
            applicationId,
            reviewStage
        ] = String(callback.data || "").split(":");

        if (
            !["approve", "reject"].includes(decision) ||
            !applicationId ||
            !["initial", "description"].includes(reviewStage)
        ) {
            await telegramRequest("answerCallbackQuery", {
                callback_query_id: callback.id,
                text: "Invalid review decision.",
                show_alert: true
            });

            return res.sendStatus(200);
        }

        // GET THE EXISTING MOCKAPI RECORD.
        const recordResponse = await fetch(
            mockApiRecordUrl(applicationId)
        );

        if (!recordResponse.ok) {
            throw new Error(
                "Application not found in MockAPI."
            );
        }

        const application = await recordResponse.json();

        // VERIFY THAT THE DECISION MATCHES THE CURRENT STAGE.
        const expectedStatus =
            reviewStage === "initial"
                ? "initial_pending"
                : "description_pending";

        if (application.status !== expectedStatus) {
            await telegramRequest("answerCallbackQuery", {
                callback_query_id: callback.id,
                text: `This review is no longer pending (${application.status}).`,
                show_alert: true
            });

            return res.sendStatus(200);
        }

        // DETERMINE THE NEW STATUS.
        let newStatus;

        if (reviewStage === "initial") {
            newStatus =
                decision === "approve"
                    ? "initial_approved"
                    : "initial_rejected";
        } else {
            newStatus =
                decision === "approve"
                    ? "approved"
                    : "description_rejected";
        }

        const now = new Date().toISOString();

        const changes = {
            status: newStatus
        };

        if (reviewStage === "initial") {
            changes.initial_decision = decision;
            changes.initial_decision_at = now;
        } else {
            changes.description_decision = decision;
            changes.description_decision_at = now;
        }

        // SAVE THE ADMIN DECISION TO THE SAME RECORD.
        const updatedApplication = await updateApplication(
            applicationId,
            application,
            changes
        );

        const reviewLabel =
            reviewStage === "initial"
                ? "FIRST REVIEW — PERSONAL DETAILS"
                : "SECOND REVIEW — DESCRIPTION";

        const resultLabel =
            decision === "approve"
                ? "APPROVED"
                : "REJECTED";

        const updatedMessage = [
            decision === "approve"
                ? "✅ APPLICATION APPROVED"
                : "❌ APPLICATION REJECTED",

            "",
            reviewLabel,
            "",
            `Applicant: ${application.full_name || "N/A"}`,
            `Phone: ${application.phone_number || "N/A"}`,
            `Loan amount: BWP ${application.loan_amount_bwp ?? "N/A"}`,
            `Period: ${application.period_months ?? "N/A"} months`,

            ...(reviewStage === "description"
                ? [
                    "",
                    "Applicant description:",
                    application.description || "No description"
                ]
                : []),

            "",
            `Application ID: ${applicationId}`,
            `New status: ${updatedApplication.status}`,
            `Decision time: ${now}`
        ].join("\n");

        // UPDATE THE TELEGRAM REVIEW MESSAGE.
        await telegramRequest("editMessageText", {
            chat_id: callback.message.chat.id,
            message_id: callback.message.message_id,
            text: updatedMessage
        });

        await telegramRequest("answerCallbackQuery", {
            callback_query_id: callback.id,
            text: `Review ${resultLabel.toLowerCase()}.`
        });

        console.log(
            `Application ${applicationId}: ${reviewStage} review -> ${newStatus}`
        );

        return res.sendStatus(200);

    } catch (error) {
        console.error(
            "Telegram webhook error:",
            error.message
        );

        return res.sendStatus(500);
    }
});

// --------------------------------------------------
// APPLICANT STATUS CHECK
// --------------------------------------------------

app.get("/api/status", async (req, res) => {
    try {
        const {
            id,
            token
        } = req.query;

        const application = await getApplication(id, token);

        return res.json({
            ok: true,
            status: application.status
        });

    } catch (error) {
        return sendError(
            res,
            error,
            "Unable to check application status."
        );
    }
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

if (require.main === module) {
    app.listen(PORT, () => {
        console.log(
            `Loan API running on port ${PORT}`
        );
    });
}

module.exports = app;
