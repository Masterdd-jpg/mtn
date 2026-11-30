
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

function mockApiRecordUrl(id) {
    if (!MOCKAPI_URL) {
        throw new Error("MOCKAPI_URL is not configured");
    }

    return `${MOCKAPI_URL.replace(/\/$/, "")}/${encodeURIComponent(id)}`;
}

async function telegramRequest(method, body) {
    if (!BOT_TOKEN) {
        throw new Error("TELEGRAM_BOT_TOKEN is not configured");
    }

    const response = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        }
    );

    const result = await response.json();

    if (!response.ok || !result.ok) {
        throw new Error(result.description || `Telegram ${method} failed`);
    }

    return result;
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
        throw new Error("Could not retrieve application.");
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
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            ...application,
            ...changes
        })
    });

    if (!response.ok) {
        throw new Error("Could not update application in MockAPI.");
    }

    return response.json();
}

function sendError(res, error, fallback) {
    console.error(error.message);

    return res.status(error.statusCode || 500).json({
        ok: false,
        error: error.statusCode ? error.message : fallback
    });
}

// Health check
app.get("/health", (req, res) => {
    res.json({
        ok: true,
        service: "loan-demo-api"
    });
});

// Homepage
app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

// FIRST SUBMISSION: personal and loan details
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

        const statusToken = crypto.randomBytes(24).toString("hex");

        const applicationData = {
            full_name: full_name.trim().slice(0, 120),
            phone_number: phone_number.trim().slice(0, 30),
            loan_amount_bwp: Number(loan_amount_bwp),
            period_months: Number(period_months),
            monthly_payment_bwp: Number(monthly_payment_bwp) || 0,
            total_repayment_bwp: Number(total_repayment_bwp) || 0,

            description: "",
            alternative_phone_number: "",

            status: "initial_pending",
            status_token: statusToken,

            created_at: new Date().toISOString(),
            initial_submitted_at: new Date().toISOString()
        };

        const saveResponse = await fetch(MOCKAPI_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(applicationData)
        });

        if (!saveResponse.ok) {
            throw new Error("Failed to save application to MockAPI.");
        }

        const savedApplication = await saveResponse.json();

        let telegramNotification = "sent";

        try {
            await sendTelegramNotification(savedApplication.id, "initial");
        } catch (telegramError) {
            telegramNotification = "failed";
            console.error(
                "First review notification failed:",
                telegramError.message
            );
        }

        return res.status(201).json({
            ok: true,
            message: "Initial application submitted.",
            id: savedApplication.id,
            token: savedApplication.status_token,
            status: savedApplication.status,
            telegram_notification: telegramNotification
        });

    } catch (error) {
        return sendError(res, error, "Application submission failed.");
    }
});

// SECOND SUBMISSION: applicant's description
app.post("/api/description", async (req, res) => {
    try {
        const { id, token, description } = req.body;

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

        // Only applicants approved at the first stage,
        // or rejected at the description stage, may submit here.
        if (
            !["initial_approved", "description_rejected"].includes(
                application.status
            )
        ) {
            return res.status(403).json({
                ok: false,
                error: "The description page is not available at this stage."
            });
        }

        const updated = await updateApplication(id, application, {
            description: description.trim(),
            status: "description_pending",
            description_submitted_at: new Date().toISOString(),
            description_decision_at: null
        });

        let telegramNotification = "sent";

        try {
            await sendTelegramNotification(updated.id, "description");
        } catch (telegramError) {
            telegramNotification = "failed";
            console.error(
                "Second review notification failed:",
                telegramError.message
            );
        }

        return res.json({
            ok: true,
            message: "Description submitted for second review.",
            status: updated.status,
            telegram_notification: telegramNotification
        });

    } catch (error) {
        return sendError(res, error, "Unable to submit description.");
    }
});

// Save an alternative contact number after BOTH approvals.
app.post("/api/alternative-phone", async (req, res) => {
    try {
        const { id, token, alternative_phone_number } = req.body;

        const alternativePhone = String(
            alternative_phone_number || ""
        ).trim();

        const digits = alternativePhone.replace(/\D/g, "");

        if (digits.length < 7 || digits.length > 15) {
            return res.status(400).json({
                ok: false,
                error: "Enter a valid alternative phone number."
            });
        }

        const application = await getApplication(id, token);

        if (application.status !== "approved") {
            return res.status(403).json({
                ok: false,
                error: "This step is available only after both reviews are approved."
            });
        }

        const updated = await updateApplication(id, application, {
            alternative_phone_number: alternativePhone,
            alternative_phone_updated_at: new Date().toISOString()
        });

        return res.json({
            ok: true,
            message: "Alternative contact number saved.",
            id: updated.id
        });

    } catch (error) {
        return sendError(
            res,
            error,
            "Unable to save alternative phone number."
        );
    }
});

// TELEGRAM ADMIN REVIEW WEBHOOK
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
            throw new Error("Telegram webhook environment variables are missing.");
        }

        // Verify administrator identity.
        if (String(callback.from.id) !== String(ADMIN_USER_ID)) {
            await telegramRequest("answerCallbackQuery", {
                callback_query_id: callback.id,
                text: "You are not authorized to review this application.",
                show_alert: true
            });

            return res.sendStatus(200);
        }

        // Verify review chat.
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

        // Callback format: approve:APPLICATION_ID:initial
        // or reject:APPLICATION_ID:description
        const [decision, applicationId, reviewStage] =
            String(callback.data || "").split(":");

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

        const recordResponse = await fetch(
            mockApiRecordUrl(applicationId)
        );

        if (!recordResponse.ok) {
            throw new Error("Application not found in MockAPI.");
        }

        const application = await recordResponse.json();

        // Enforce the correct stage.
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
            changes.initial_decision_at = now;
            changes.initial_decision = decision;
        } else {
            changes.description_decision_at = now;
            changes.description_decision = decision;
        }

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
            newStatus === "initial_approved" ||
            newStatus === "approved"
                ? "APPROVED"
                : "REJECTED";

        const updatedMessage = [
            resultLabel === "APPROVED"
                ? "✅ APPLICATION " + resultLabel
                : "❌ APPLICATION " + resultLabel,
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
            `Application ID: ${application.id}`,
            `New status: ${updatedApplication.status}`,
            `Decision time: ${now}`
        ].join("\n");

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
        console.error("Telegram webhook error:", error.message);
        return res.sendStatus(500);
    }
});

// APPLICANT STATUS CHECK
app.get("/api/status", async (req, res) => {
    try {
        const { id, token } = req.query;

        const application = await getApplication(id, token);

        return res.json({
            ok: true,
            status: application.status
        });

    } catch (error) {
        return sendError(res, error, "Unable to check application status.");
    }
});

const PORT = process.env.PORT || 3000;

if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Loan API running on port ${PORT}`);
    });
}

module.exports = app;
