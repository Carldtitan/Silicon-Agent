import { WebSocketProvider } from "../contexts/WebSocketProvider";
import { IdeApp } from "./IdeApp";
import "./App.css";

// ---------------------------------------------------------------------------
// SiliconAgent application root.
//
// `App` owns the WebSocket connection lifecycle by wrapping the IDE shell in
// `WebSocketProvider`. The actual IDE layout and all WebSocket wiring lives in
// `IdeApp`, which consumes the connection via `useWebSocket()` (task 14.1).
//
// The three-column resizable layout (Code_Editor / Visualization_Pane /
// Chat_Interface) with the full-width 32px Status_Bar (Requirement 1) is
// rendered by `IdeApp`.
// ---------------------------------------------------------------------------

function App() {
  return (
    <WebSocketProvider>
      <IdeApp />
    </WebSocketProvider>
  );
}

export default App;
