import { Dashboard } from "./companion-dashboard";
import "./main-inventory.css";

export default function MainInventory({ expired }: { expired: () => void }) {
  return (
    <div className="main-inventory">
      <Dashboard expired={expired} readOnly />
    </div>
  );
}
