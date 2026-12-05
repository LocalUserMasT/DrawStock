import { usePath } from "./router";
import { Home } from "./screens/Home";
import { RoomPage } from "./screens/RoomPage";

export function App() {
  const path = usePath();
  const m = path.match(/^\/r\/([A-Za-z0-9]{6})\/?$/);
  if (m) return <RoomPage key={m[1].toUpperCase()} code={m[1].toUpperCase()} />;
  return <Home />;
}
