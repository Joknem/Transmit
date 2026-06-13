import { useState } from "react";
import {
  Check,
  FileArchive,
  FileText,
  FolderOpen,
  HardDrive,
  Laptop,
  MoreVertical,
  RefreshCw,
  Send,
  Smartphone
} from "lucide-react";
import { DeviceCard, type Device } from "./components/DeviceCard";
import { DropZone } from "./components/DropZone";
import { Sidebar } from "./components/Sidebar";
import { TransferItem, type TransferItemData } from "./components/TransferItem";

const devices: Device[] = [
  {
    id: "macbook",
    name: "MacBook Pro",
    detail: "192.168.1.18",
    state: "在线",
    icon: Laptop,
    accent: "blue"
  },
  {
    id: "workstation",
    name: "Windows 工作站",
    detail: "lab-workstation",
    state: "在线",
    icon: HardDrive,
    accent: "green"
  },
  {
    id: "pixel",
    name: "Pixel 设备",
    detail: "usb-debug",
    state: "在线",
    icon: Smartphone,
    accent: "teal"
  },
  {
    id: "nas",
    name: "NAS",
    detail: "storage.local",
    state: "可用",
    icon: HardDrive,
    accent: "indigo"
  },
  {
    id: "server",
    name: "测试服务器",
    detail: "192.168.1.100",
    location: "卧室",
    state: "在线",
    icon: HardDrive,
    accent: "green"
  }
];

const transfers: TransferItemData[] = [
  {
    id: "1",
    fileName: "project_report.docx",
    size: "1.25 GB",
    progress: 82,
    speed: "24 MB/s",
    status: "running",
    icon: FileText,
    color: "blue"
  },
  {
    id: "2",
    fileName: "dataset_backup.zip",
    size: "4.68 GB",
    progress: 46,
    speed: "71 MB/s",
    status: "running",
    icon: FileArchive,
    color: "amber"
  },
  {
    id: "3",
    fileName: "release_assets",
    size: "428 MB",
    progress: 100,
    speed: "已完成",
    status: "complete",
    icon: FolderOpen,
    color: "orange"
  }
];

function App() {
  const [selectedDeviceId, setSelectedDeviceId] = useState("macbook");
  return (
    <main className="app-shell">
      <section className="window">
        <header className="titlebar">
          <div className="brand">
            <span className="brand-mark">
              <Send size={20} strokeWidth={2.4} />
            </span>
            <span>Transmit</span>
          </div>
          <div className="window-actions" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </header>

        <div className="workspace">
          <Sidebar active="send" />

          <section className="content-panel">
            <div className="content-header">
              <div>
                <p className="eyebrow">发送</p>
                <h1>远程目标</h1>
              </div>
              <div className="toolbar">
                <button className="icon-button" aria-label="刷新目标">
                  <RefreshCw size={19} />
                </button>
                <button className="icon-button" aria-label="更多操作">
                  <MoreVertical size={19} />
                </button>
              </div>
            </div>

            <div className="device-grid" aria-label="远程目标">
              {devices.map((device) => (
                <DeviceCard 
                    key={device.id} 
                    device={{
                        ...device,
                        selected: device.id === selectedDeviceId
                    }}
                    onSelect = {() => setSelectedDeviceId(device.id)}
                    />
              ))}
            </div>

            <DropZone />

            <section className="queue-section" aria-label="传输队列">
              <div className="queue-title">
                <h2>传输队列</h2>
                <span>{transfers.length}</span>
              </div>
              <div className="transfer-list">
                {transfers.map((transfer) => (
                  <TransferItem key={transfer.id} transfer={transfer} />
                ))}
              </div>
            </section>

            <footer className="summary-bar">
              <div>
                <span>总速度</span>
                <strong>95 MB/s</strong>
              </div>
              <div>
                <span>已完成</span>
                <strong>1 / 3</strong>
              </div>
              <button type="button">
                <Check size={16} />
                清空完成
              </button>
            </footer>
          </section>
        </div>
      </section>
    </main>
  );
}

export default App;
