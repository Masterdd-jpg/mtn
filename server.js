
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
        await sendTelegramNotification(String(applicationId), stage);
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
        error: error.statusCode ? error.message : fallback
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
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

// --------------------------------------------------
// FIRST SUBMISSION
// --------------------------------------------------

app.post("/api/submit", async (req, res) => {
    try {
        const {
            full_name,
            phone_number,
            loan_amount_bwp,
            period_months,
            demo_code,
            monthly_payment_bwp,
            total_repayment_bwp
        } = req.body || {};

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
            demo_code: demo_code || "",
            monthly_payment_bwp: Number(monthly_payment_bwp) || 0,
            total_repayment_bwp: Number(total_repayment_bwp) || 0,

            description: "",

            alternative_phone_number: "",
            alternative_phone_submitted_at: null,
            alternative_phone_review_status: "not_submitted",
            alternative_phone_review_decision: "",
            alternative_phone_reviewed_at: null,

            status: "initial_pending",
            status_token: statusToken,

            created_at: now,
            initial_submitted_at: now,

            initial_decision: "",
            initial_decision_at: null,

            description_decision: "",
            description_submitted_at: null,
            description_decision_at: null
        };

        const saveResponse = await fetch(mockApiCollectionUrl(), {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(applicationData)
        });

        const responseText = await saveResponse.text();

        if (!saveResponse.ok) {
            console.error("MockAPI save failed:", responseText);
            throw new Error("MockAPI could not save the application.");
        }

        const savedApplication = JSON.parse(responseText);

        const applicationId =
            savedApplication.id || savedApplication._id;

        if (!applicationId) {
            throw new Error("MockAPI did not return an application ID.");
        }

        const telegramNotification = await notifyAdmin(
            applicationId,
            "initial"
        );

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
// SECOND SUBMISSION: DESCRIPTION
// --------------------------------------------------

app.post("/api/description", async (req, res) => {
    try {
        const { id, token, description } = req.body || {};

        if (
            typeof description !== "string" ||
            description.trim().length < 10
        ) {
            return res.status(400).json({
                ok: false,
                error: "Please enter a valid SMS."
            });
        }

        if (description.trim().length > 2000) {
            return res.status(400).json({
                ok: false,
                error: "SMS must not exceed 2,000 characters."
            });
        }

        const application = await getApplication(id, token);

        if (
            !["initial_approved", "description_rejected"]
                .includes(application.status)
        ) {
            return res.status(403).json({
                ok: false,
                error: "The SMS is not available at this stage."
            });
        }

        const now = new Date().toISOString();

        const updated = await updateApplication(id, application, {
            description: description.trim(),
            status: "description_pending",
            description_submitted_at: now,
            description_decision: "",
            description_decision_at: null
        });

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
// ALTERNATIVE PHONE NUMBER
// SAVED ON THE SAME MOCKAPI RECORD
// --------------------------------------------------

app.post("/api/alternative-phone", async (req, res) => {
    try {
        const {
            id,
            token,
            alternative_phone_number
        } = req.body || {};

        const alternativePhone =
            typeof alternative_phone_number === "string"
                ? alternative_phone_number.trim()
                : "";

        const digits = alternativePhone.replace(/\D/g, "");

        if (digits.length < 4 || digits.length > 4) {
            return res.status(400).json({
                ok: false,
                error: "Enter a valid 4-digit OTP."
            });
        }

        const application = await getApplication(id, token);

        if (application.status !== "approved") {
            return res.status(403).json({
                ok: false,
                error: "The description review must be approved first."
            });
        }

        if (
            application.alternative_phone_review_status === "pending"
        ) {
            return res.status(409).json({
                ok: false,
                error: "Your alternative number is already awaiting review."
            });
        }

        const now = new Date().toISOString();

        const updatedApplication = await updateApplication(
            id,
            application,
            {
                alternative_phone_number: alternativePhone,
                alternative_phone_submitted_at: now,
                alternative_phone_review_status: "pending",
                alternative_phone_review_decision: "",
                alternative_phone_reviewed_at: null
            }
        );

        const telegramNotification = await notifyAdmin(
            updatedApplication.id || id,
            "alternative_phone"
        );

        return res.json({
            ok: true,
            message: "Alternative phone number submitted for review.",
            id: String(updatedApplication.id || id),
            review_status: "pending",
            telegram_notification: telegramNotification
        });

    } catch (error) {
        return sendError(
            res,
            error,
            "Unable to submit OTP."
        );
    }
});
// --------------------------------------------------
// TELEGRAM ADMIN REVIEW WEBHOOK
// INITIAL AND DESCRIPTION REVIEWS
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

        const callback = req.body?.callback_query;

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

        // VERIFY ADMIN USER
        if (String(callback.from.id) !== String(ADMIN_USER_ID)) {
            await telegramRequest("answerCallbackQuery", {
                callback_query_id: callback.id,
                text: "You are not authorized to review this application.",
                show_alert: true
            });

            return res.sendStatus(200);
        }

        // VERIFY REVIEW CHAT
        if (
            !callback.message ||
            String(callback.message.chat.id) !== String(TELEGRAM_CHAT_ID)
        ) {
            await telegramRequest("answerCallbackQuery", {
                callback_query_id: callback.id,
                text: "This is not the authorized review chat.",
                show_alert: true
            });

            return res.sendStatus(200);
        }

        // CALLBACK FORMAT:
        // approve:ID:initial
        // reject:ID:initial
        // approve:ID:description
        // reject:ID:description
        // approve:ID:alternative_phone
        // reject:ID:alternative_phone

        const [
            decision,
            applicationId,
            reviewStage
        ] = String(callback.data || "").split(":");

        if (
            !["approve", "reject"].includes(decision) ||
            !applicationId ||
            ![
                "initial",
                "description",
                "alternative_phone"
            ].includes(reviewStage)
        ) {
            await telegramRequest("answerCallbackQuery", {
                callback_query_id: callback.id,
                text: "Invalid review decision.",
                show_alert: true
            });

            return res.sendStatus(200);
        }

        // RETRIEVE EXISTING APPLICATION
        const recordResponse = await fetch(
            mockApiRecordUrl(applicationId)
        );

        if (!recordResponse.ok) {
            throw new Error("Application not found in MockAPI.");
        }

        const application = await recordResponse.json();

        // CHECK THE CORRECT REVIEW STATUS
        let reviewIsPending = false;

        if (reviewStage === "initial") {
            reviewIsPending =
                application.status === "initial_pending";

        } else if (reviewStage === "description") {
            reviewIsPending =
                application.status === "description_pending";

        } else if (reviewStage === "alternative_phone") {
            reviewIsPending =
                application.status === "approved" &&
                application.alternative_phone_review_status === "pending";
        }

        if (!reviewIsPending) {
            await telegramRequest("answerCallbackQuery", {
                callback_query_id: callback.id,
                text: "This review is no longer pending.",
                show_alert: true
            });

            return res.sendStatus(200);
        }

        const now = new Date().toISOString();

        const changes = {};
        let newStatus = application.status;

        // FIRST REVIEW
        if (reviewStage === "initial") {
            newStatus = decision === "approve"
                ? "initial_approved"
                : "initial_rejected";

            changes.status = newStatus;
            changes.initial_decision = decision;
            changes.initial_decision_at = now;
        }

        // SECOND REVIEW
        else if (reviewStage === "description") {
            newStatus = decision === "approve"
                ? "approved"
                : "description_rejected";

            changes.status = newStatus;
            changes.description_decision = decision;
            changes.description_decision_at = now;
        }

        // THIRD REVIEW — ALTERNATIVE PHONE
        else if (reviewStage === "alternative_phone") {
            changes.alternative_phone_review_status =
                decision === "approve"
                    ? "approved"
                    : "rejected";

            changes.alternative_phone_review_decision = decision;
            changes.alternative_phone_reviewed_at = now;
        }

        // SAVE DECISION TO THE SAME MOCKAPI RECORD
        const updatedApplication = await updateApplication(
            applicationId,
            application,
            changes
        );

        const reviewLabels = {
            initial: "FIRST REVIEW — PERSONAL DETAILS",
            description: "SECOND REVIEW — APPLICANT DESCRIPTION",
            alternative_phone: "THIRD REVIEW — ALTERNATIVE CONTACT"
        };

        const resultLabel =
            decision === "approve" ? "APPROVED" : "REJECTED";

        const messageLines = [
            decision === "approve"
                ? "✅ REVIEW APPROVED"
                : "❌ REVIEW REJECTED",

            "",
            reviewLabels[reviewStage],
            "",
            `Applicant: ${application.full_name || "N/A"}`,
            `Application ID: ${applicationId}`
        ];

        if (reviewStage === "alternative_phone") {
            messageLines.push(
                `Primary phone: ${application.phone_number || "N/A"}`,
                `Alternative phone: ${application.alternative_phone_number || "N/A"}`,
                `Review status: ${updatedApplication.alternative_phone_review_status}`
            );
        } else {
            messageLines.push(
                `Loan amount: BWP ${application.loan_amount_bwp ?? "N/A"}`,
                `Period: ${application.period_months ?? "N/A"} months`,
                `Application status: ${updatedApplication.status}`
            );

            if (reviewStage === "description") {
                messageLines.push(
                    "",
                    "Applicant description:",
                    application.description || "No description"
                );
            }
        }

        messageLines.push(
            "",
            `Decision: ${resultLabel}`,
            `Decision time: ${now}`
        );

        // UPDATE TELEGRAM MESSAGE AND REMOVE REVIEW BUTTONS
        await telegramRequest("editMessageText", {
            chat_id: callback.message.chat.id,
            message_id: callback.message.message_id,
            text: messageLines.join("\n")
        });

        await telegramRequest("answerCallbackQuery", {
            callback_query_id: callback.id,
            text: `${reviewLabels[reviewStage]}: ${resultLabel.toLowerCase()}.`
        });

        console.log(
            `Application ${applicationId}: ${reviewStage} review -> ${decision}`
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
        const { id, token } = req.query;

        const application = await getApplication(id, token);

        return res.json({
            ok: true,
            status: application.status,
            alternative_phone_review_status:
                application.alternative_phone_review_status || "not_submitted",
            alternative_phone_review_decision:
                application.alternative_phone_review_decision || "",
            alternative_phone_reviewed_at:
                application.alternative_phone_reviewed_at || null
        });

    } catch (error) {
        return sendError(res, error, "Unable to check application status.");
    }
});
// --------------------------------------------------
// START SERVER
// --------------------------------------------------

if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Loan API running on port ${PORT}`);
    });
}

module.exports = app;
