import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/app.css";
import "./styles/yorozuya.css";
import "./styles/controls.css";
import "./styles/home.css";
import "./styles/settings.css";
import "./styles/phone.css";
import "./styles/records.css";
import "./styles/dialogs.css";
import "./styles/transfers.css";
import "./styles/workspace.css";
import "./styles/polish.css";
import "./styles/theme.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>,
);
