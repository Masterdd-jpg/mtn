
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const MOCKAPI_URL = process.env.MOCKAPI_URL;

async function sendTelegramNotification(applicationId, stage) {
    if (!BOT_TOKEN || !CHAT_ID || !MOCKAPI_URL) {
        throw new Error("Telegram or MockAPI environment variables are missing.");
    }

    if (!["initial", "description"].includes(stage)) {
        throw new Error("Invalid review stage.");
    }

    const recordUrl =
        `${MOCKAPI_URL.replace(/\/$/, "")}/${encodeURIComponent(applicationId)}`;

    const recordResponse = await fetch(recordUrl);

    if (!recordResponse.ok) {
        throw new Error("Could not retrieve application from MockAPI.");
    }

    const application = await recordResponse.json();

    const isDescriptionReview = stage === "description";

    const heading = isDescriptionReview
        ? "SECOND REVIEW — APPLICANT DESCRIPTION"
        : "FIRST REVIEW — INITIAL APPLICATION";

    const lines = [
        "📋 NEW LOAN APPLICATION",
        "",
        heading,
        "",
        `Applicant: ${application.full_name || "N/A"}`,
        `Phone: ${application.phone_number || "N/A"}`,
        `Loan amount: BWP ${application.loan_amount_bwp ?? "N/A"}`,
        `Repayment period: ${application.period_months ?? "N/A"} months`,
        `Monthly payment: BWP ${application.monthly_payment_bwp ?? "N/A"}`,
        `Total repayment: BWP ${application.total_repayment_bwp ?? "N/A"}`
    ];

    if (isDescriptionReview) {
        lines.push(
            "",
            "APPLICANT DESCRIPTION:",
            application.description || "No description provided."
        );
    }

    lines.push(
        "",
        `Application ID: ${application.id}`,
        `Review stage: ${stage === "initial" ? "1 of 2" : "2 of 2"}`,
        `Status: ${application.status}`
    );

    const keyboard = {
        inline_keyboard: [
            [
                {
                    text: "✅ Approve",
                    callback_data: `approve:${application.id}:${stage}`
                },
                {
                    text: "❌ Reject",
                    callback_data: `reject:${application.id}:${stage}`
                }
            ]
        ]
    };

    const response = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                chat_id: CHAT_ID,
                text: lines.join("\n"),
                reply_markup: keyboard
            })
        }
    );

    const result = await response.json();

    if (!response.ok || !result.ok) {
        throw new Error(
            result.description || "Telegram notification failed."
        );
    }

    return result;
}

module.exports = sendTelegramNotification;
