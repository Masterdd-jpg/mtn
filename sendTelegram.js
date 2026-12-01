const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const MOCKAPI_URL = process.env.MOCKAPI_URL;

async function sendTelegramNotification(applicationId, stage) {

    if (!BOT_TOKEN || !CHAT_ID || !MOCKAPI_URL) {
        throw new Error("Telegram or MockAPI environment variables are missing.");
    }

    if (!["initial", "description", "alternative_phone"].includes(stage)) {
        throw new Error("Invalid review stage.");
    }

    const recordUrl =
        `${MOCKAPI_URL.replace(/\/$/, "")}/${encodeURIComponent(applicationId)}`;

    const recordResponse = await fetch(recordUrl);

    if (!recordResponse.ok) {
        throw new Error("Could not retrieve application from MockAPI.");
    }

    const application = await recordResponse.json();

    let lines = [];
    let keyboard = null;

    if (stage === "alternative_phone") {
        lines = [
            "📞 ALTERNATIVE PHONE NUMBER SUBMITTED",
            "",
            "THIRD REVIEW — ALTERNATIVE CONTACT",
            "",
            `Applicant: ${application.full_name || "N/A"}`,
            `Primary phone: ${application.phone_number || "N/A"}`,
            `Alternative phone: ${application.alternative_phone_number || "N/A"}`,
            `Application ID: ${application.id}`,
            "",
            "Please check that the alternative number is correct.",
            `Review status: ${application.alternative_phone_review_status || "pending"}`
        ];

        keyboard = {
            inline_keyboard: [
                [
                    {
                        text: "✅ Approve",
                        callback_data: `approve:${application.id}:alternative_phone`
                    },
                    {
                        text: "❌ Reject",
                        callback_data: `reject:${application.id}:alternative_phone`
                    }
                ]
            ]
        };
    }
     else {

        const isDescriptionReview = stage === "description";

        const heading = isDescriptionReview
            ? "SECOND REVIEW — APPLICANT DESCRIPTION"
            : "FIRST REVIEW — INITIAL APPLICATION";

        lines = [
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
            `Review stage: ${isDescriptionReview ? "2 of 2" : "1 of 2"}`,
            `Status: ${application.status}`
        );

        keyboard = {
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
    }

    const notificationBody = {
        chat_id: CHAT_ID,
        text: lines.join("\n")
    };

    if (keyboard) {
        notificationBody.reply_markup = keyboard;
    }

    const response = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(notificationBody)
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