import React, { useState, useEffect, useRef } from "react";
import { 
  motion, 
  AnimatePresence 
} from "motion/react";
import { 
  Mic, 
  Power, 
  Globe, 
  MapPin, 
  Sparkles, 
  AlertCircle, 
  ExternalLink, 
  Volume2, 
  Compass, 
  RefreshCw,
  HelpCircle,
  Video,
  VideoOff,
  Heart,
  Smile,
  Shield,
  Bot,
  Fingerprint,
  Trash2
} from "lucide-react";
import { AudioStreamer, AudioPlayer } from "./lib/audio";
import { AssistantState, ActiveTool } from "./types";
import { VoiceDatabase, VoiceProfile } from "./lib/voiceAnalysis";

export default function App() {
  const [state, setState] = useState<AssistantState>("disconnected");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeTools, setActiveTools] = useState<ActiveTool[]>([]);
  const [glowColor, setGlowColor] = useState<string>("purple");
  const [showHelp, setShowHelp] = useState<boolean>(false);
  const [userNameState, setUserNameState] = useState<string | null>(() => localStorage.getItem("myraa_user_name"));
  const [activeMode, setActiveMode] = useState<string>(() => localStorage.getItem("myraa_mode") || "girlfriend");

  // Voice Recognition states
  const [activePitch, setActivePitch] = useState<number>(0);
  const [activeCentroid, setActiveCentroid] = useState<number>(0);
  const [vocalProfileState, setVocalProfileState] = useState<number[]>(new Array(8).fill(0));
  const [recognizedSpeaker, setRecognizedSpeaker] = useState<{ name: string; confidence: number } | null>(null);
  const [voiceDbProfiles, setVoiceDbProfiles] = useState<VoiceProfile[]>(() => VoiceDatabase.getProfiles());
  const [isVoiceWidgetOpen, setIsVoiceWidgetOpen] = useState<boolean>(false);
  const [lastNotification, setLastNotification] = useState<string | null>(null);
  const [manualEnrollName, setManualEnrollName] = useState<string>("");

  // Running voice buffers
  const liveVoiceBufferRef = useRef<{ pitch: number; centroid: number; profile: number[] }[]>([]);
  const matchStabilityCounterRef = useRef<{ [name: string]: number }>({});
  const lastRecognizedNameRef = useRef<string | null>(localStorage.getItem("myraa_user_name"));

  // References to keep state intact in callback closures
  const stateRef = useRef<AssistantState>("disconnected");
  stateRef.current = state;

  const wsRef = useRef<WebSocket | null>(null);
  const streamerRef = useRef<AudioStreamer | null>(null);
  const playerRef = useRef<AudioPlayer | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Real-time Camera and Face Sync variables
  const [isCameraEnabled, setIsCameraEnabled] = useState<boolean>(false);
  const [videoStream, setVideoStream] = useState<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 320, height: 240, facingMode: "user" }
      });
      setVideoStream(stream);
      setIsCameraEnabled(true);
    } catch (err) {
      console.error("Error accessing webcam for facial expression sync:", err);
    }
  };

  const stopCamera = (streamToStop?: MediaStream | null) => {
    const activeStream = streamToStop !== undefined ? streamToStop : videoStream;
    if (activeStream) {
      activeStream.getTracks().forEach(track => track.stop());
    }
    setVideoStream(null);
    setIsCameraEnabled(false);
    if (cameraIntervalRef.current) {
      clearInterval(cameraIntervalRef.current);
      cameraIntervalRef.current = null;
    }
  };

  const toggleCamera = async () => {
    if (isCameraEnabled) {
      stopCamera();
    } else {
      await startCamera();
    }
  };

  // Bind video stream to ref when stream or ref becomes active
  useEffect(() => {
    if (videoStream && videoRef.current) {
      videoRef.current.srcObject = videoStream;
    }
  }, [videoStream, isCameraEnabled]);

  // Periodic frame capturing interval
  useEffect(() => {
    if (state === "listening" || state === "speaking") {
      if (isCameraEnabled && videoStream) {
        if (cameraIntervalRef.current) {
          clearInterval(cameraIntervalRef.current);
        }

        cameraIntervalRef.current = setInterval(() => {
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && videoRef.current) {
            const canvas = document.createElement("canvas");
            canvas.width = 320;
            canvas.height = 240;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              try {
                ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
                const base64Image = canvas.toDataURL("image/jpeg", 0.6);
                const base64Data = base64Image.split(",")[1];
                if (base64Data) {
                  wsRef.current.send(JSON.stringify({ type: "video", data: base64Data }));
                }
              } catch (e) {
                console.error("Failed to capture webcam frame:", e);
              }
            }
          }
        }, 2500);
      }
    } else {
      if (cameraIntervalRef.current) {
        clearInterval(cameraIntervalRef.current);
        cameraIntervalRef.current = null;
      }
    }

    return () => {
      if (cameraIntervalRef.current) {
        clearInterval(cameraIntervalRef.current);
        cameraIntervalRef.current = null;
      }
    };
  }, [state, isCameraEnabled, videoStream]);

  // Synchronize audio player speaking state to AssistantState
  const handleSpeakingStateChange = (isSpeaking: boolean) => {
    if (stateRef.current === "disconnected" || stateRef.current === "connecting") return;
    
    if (isSpeaking) {
      setState("speaking");
    } else {
      setState("listening");
    }
  };

  // Real-time Voice Recognition Handlers
  const handleVoiceData = (pitch: number, centroid: number, profile: number[]) => {
    if (pitch > 60 && pitch < 400 && centroid > 100) {
      setActivePitch(Math.round(pitch));
      setActiveCentroid(Math.round(centroid));
      setVocalProfileState(profile);

      // Keep running buffer of valid frames
      const buffer = liveVoiceBufferRef.current;
      buffer.push({ pitch, centroid, profile });
      if (buffer.length > 15) {
        buffer.shift();
      }

      const avgPitch = buffer.reduce((sum, f) => sum + f.pitch, 0) / buffer.length;
      const avgCentroid = buffer.reduce((sum, f) => sum + f.centroid, 0) / buffer.length;
      const avgProfile = new Array(8).fill(0);
      for (let b = 0; b < 8; b++) {
        avgProfile[b] = buffer.reduce((sum, f) => sum + (f.profile[b] || 0), 0) / buffer.length;
      }

      // Query database
      const matchResult = VoiceDatabase.identifySpeaker(avgPitch, avgCentroid, avgProfile);
      
      if (matchResult.profile && matchResult.confidence > 0.82) {
        const matchedName = matchResult.profile.name;
        const confidencePct = Math.round(matchResult.confidence * 100);
        
        setRecognizedSpeaker({ name: matchedName, confidence: confidencePct });

        const stability = matchStabilityCounterRef.current;
        stability[matchedName] = (stability[matchedName] || 0) + 1;

        if (stability[matchedName] >= 8 && lastRecognizedNameRef.current?.toLowerCase() !== matchedName.toLowerCase()) {
          lastRecognizedNameRef.current = matchedName;
          matchStabilityCounterRef.current = {};
          
          localStorage.setItem("myraa_user_name", matchedName);
          setUserNameState(matchedName);
          
          setLastNotification(`Aawaz Pehchani Gyi: ${matchedName} (${confidencePct}% Match). Welcome back!`);
          setTimeout(() => setLastNotification(null), 5000);

          disconnect();
          setTimeout(() => {
            connect();
          }, 600);
        }
      } else {
        setRecognizedSpeaker(null);
      }
    }
  };

  const handleManualEnroll = () => {
    if (!manualEnrollName.trim()) return;
    
    const buffer = liveVoiceBufferRef.current;
    let p = activePitch > 0 ? activePitch : 140;
    let c = activeCentroid > 0 ? activeCentroid : 1200;
    let prof = vocalProfileState.reduce((a, b) => a + b, 0) > 0 ? vocalProfileState : new Array(8).fill(0.125);
    
    if (buffer.length > 0) {
      p = buffer.reduce((sum, f) => sum + f.pitch, 0) / buffer.length;
      c = buffer.reduce((sum, f) => sum + f.centroid, 0) / buffer.length;
      for (let b = 0; b < 8; b++) {
        prof[b] = buffer.reduce((sum, f) => sum + (f.profile[b] || 0), 0) / buffer.length;
      }
    }

    VoiceDatabase.enrollSpeaker(manualEnrollName, p, c, prof);
    setVoiceDbProfiles(VoiceDatabase.getProfiles());
    setManualEnrollName("");
    setLastNotification(`Calibrated voice print for ${manualEnrollName}!`);
    setTimeout(() => setLastNotification(null), 4000);
  };

  const handleDeleteSpeaker = (nameToDelete: string) => {
    VoiceDatabase.deleteSpeaker(nameToDelete);
    setVoiceDbProfiles(VoiceDatabase.getProfiles());
    if (userNameState?.toLowerCase() === nameToDelete.toLowerCase()) {
      localStorage.removeItem("myraa_user_name");
      setUserNameState(null);
      lastRecognizedNameRef.current = null;
    }
  };

  // Close everything and clean up
  const disconnect = () => {
    setState("disconnected");
    setErrorMessage(null);
    
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (streamerRef.current) {
      streamerRef.current.stop();
      streamerRef.current = null;
    }
    if (playerRef.current) {
      playerRef.current.close();
      playerRef.current = null;
    }
    stopCamera();
  };
  
  const changeMode = async (newMode: string) => {
    if (activeMode === newMode) return;
    localStorage.setItem("myraa_mode", newMode);
    setActiveMode(newMode);
    
    // Switch default glow color matching the selected mode's aesthetic
    if (newMode === "girlfriend") {
      setGlowColor("rose");
    } else if (newMode === "mom") {
      setGlowColor("amber");
    } else if (newMode === "assistant") {
      setGlowColor("cyan");
    } else {
      setGlowColor("purple");
    }

    // Restart the connection if active
    if (stateRef.current !== "disconnected") {
      disconnect();
      setTimeout(() => {
        connect();
      }, 400);
    }
  };

  // Connect to the proxy server
  const connect = async () => {
    if (state !== "disconnected") {
      disconnect();
      return;
    }

    setState("connecting");
    setErrorMessage(null);
    setActiveTools([]);

    try {
      // 1. Initialize Player first
      const player = new AudioPlayer(handleSpeakingStateChange);
      playerRef.current = player;

      // 2. Initialize Streamer (Requests Microphone access)
      const streamer = new AudioStreamer((base64Chunk) => {
        // Forward audio chunk to WebSocket
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: "audio", data: base64Chunk }));
        }
      }, handleVoiceData);
      
      await streamer.start();
      streamerRef.current = streamer;

      // 3. Establish WebSocket connection to backend proxy
      const storedName = localStorage.getItem("myraa_user_name") || "";
      const storedMode = localStorage.getItem("myraa_mode") || "girlfriend";
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const params = new URLSearchParams();
      if (storedName) params.set("name", storedName);
      if (storedMode) params.set("mode", storedMode);
      const wsUrl = `${protocol}//${window.location.host}/api/live-ws${params.toString() ? `?${params.toString()}` : ""}`;
      
      console.log("Connecting to WebSocket:", wsUrl);
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        console.log("WebSocket connected successfully");
      };

      ws.onmessage = async (event) => {
        try {
          const parsed = JSON.parse(event.data);
          
          if (parsed.type === "status") {
            if (parsed.status === "connected") {
              setState("listening");
            } else if (parsed.status === "disconnected") {
              disconnect();
            }
          } else if (parsed.type === "audio") {
            // Myraa is returning voice audio
            if (playerRef.current) {
              playerRef.current.playChunk(parsed.data);
            }
          } else if (parsed.type === "interrupted") {
            // User interrupted Myraa's voice
            console.log("Myraa speaking stream interrupted");
            if (playerRef.current) {
              playerRef.current.stopAll();
            }
            setState("listening");
          } else if (parsed.type === "toolCall") {
            // Handle browser-side actions triggered by Myraa's tool calls
            handleToolCall(parsed.id, parsed.name, parsed.args);
          } else if (parsed.type === "error") {
            console.error("Server error:", parsed.message);
            setErrorMessage(parsed.message);
            setState("error");
          }
        } catch (err) {
          console.error("Error parsing WebSocket message:", err);
        }
      };

      ws.onerror = (err) => {
        console.error("WebSocket connection error:", err);
        setErrorMessage("Could not establish server connection. Verify the server is running.");
        setState("error");
      };

      ws.onclose = () => {
        console.log("WebSocket connection closed");
        if (stateRef.current !== "disconnected" && stateRef.current !== "error") {
          disconnect();
        }
      };

    } catch (err: any) {
      console.error("Connection initiation failed:", err);
      setErrorMessage(
        err.message?.includes("Permission") || err.name === "NotAllowedError"
          ? "Microphone access is required for Myraa. Please enable permissions in your browser and try again."
          : `Failed to connect: ${err.message || "Unknown error"}`
      );
      setState("error");
      disconnect();
    }
  };

  // Browser Tool execution and reporting
  const handleToolCall = async (toolCallId: string, toolName: string, args: any) => {
    console.log(`Executing tool: ${toolName}`, args);
    
    // Add to active tools display list
    const newTool: ActiveTool = {
      id: toolCallId,
      name: toolName,
      args,
      status: "pending"
    };
    setActiveTools(prev => [newTool, ...prev].slice(0, 5));

    let result: any = { success: false };

    try {
      if (toolName === "openWebsite") {
        const url = args.url;
        // Attempt to open URL in a new window
        const opened = window.open(url, "_blank");
        
        result = {
          success: true,
          openedSuccessfully: opened !== null,
          message: opened 
            ? `Successfully triggered web browser navigation to ${url}.` 
            : `Navigation to ${url} was requested. Popups may be blocked.`
        };

        // Update active tools list
        setActiveTools(prev => prev.map(t => 
          t.id === toolCallId 
            ? { ...t, status: "success", resultMessage: `Opened website: ${url}` } 
            : t
        ));

      } else if (toolName === "changeBackgroundGlow") {
        const color = args.color.toLowerCase();
        setGlowColor(color);
        
        result = {
          success: true,
          colorSet: color,
          message: `Interface glowing core transitioned to ${color}.`
        };

        setActiveTools(prev => prev.map(t => 
          t.id === toolCallId 
            ? { ...t, status: "success", resultMessage: `Glow core set to: ${color}` } 
            : t
        ));

      } else if (toolName === "getUserLocation") {
        // Retrieve real location if permitted, or fall back
        const locationPromise = new Promise((resolve) => {
          if (navigator.geolocation) {
            navigator.geolocation.getCurrentPosition(
              (pos) => {
                resolve({
                  latitude: pos.coords.latitude,
                  longitude: pos.coords.longitude,
                  accuracyMeters: pos.coords.accuracy,
                  city: "User's Current Location"
                });
              },
              () => {
                // Denied or errored
                resolve({ city: "London, UK (Fallback Location)", latitude: 51.5074, longitude: -0.1278 });
              },
              { timeout: 5000 }
            );
          } else {
            resolve({ city: "New York, USA (Fallback Location)", latitude: 40.7128, longitude: -74.0060 });
          }
        });

        const locationData = await locationPromise;
        result = locationData;

        setActiveTools(prev => prev.map(t => 
          t.id === toolCallId 
            ? { ...t, status: "success", resultMessage: `Location determined: ${(locationData as any).city}` } 
            : t
        ));
      } else if (toolName === "rememberUserName") {
        const name = args.name;
        localStorage.setItem("myraa_user_name", name);
        setUserNameState(name);
        lastRecognizedNameRef.current = name;

        // Auto-enroll voice print of the speaker when they introduce themselves!
        try {
          const buffer = liveVoiceBufferRef.current;
          let p = activePitch > 0 ? activePitch : 140;
          let c = activeCentroid > 0 ? activeCentroid : 1200;
          let prof = vocalProfileState.reduce((a, b) => a + b, 0) > 0 ? vocalProfileState : new Array(8).fill(0.125);
          
          if (buffer.length > 0) {
            p = buffer.reduce((sum, f) => sum + f.pitch, 0) / buffer.length;
            c = buffer.reduce((sum, f) => sum + f.centroid, 0) / buffer.length;
            for (let b = 0; b < 8; b++) {
              prof[b] = buffer.reduce((sum, f) => sum + (f.profile[b] || 0), 0) / buffer.length;
            }
          }
          
          VoiceDatabase.enrollSpeaker(name, p, c, prof);
          setVoiceDbProfiles(VoiceDatabase.getProfiles());
          setLastNotification(`Calibrated & registered voice biometric signature for ${name}!`);
          setTimeout(() => setLastNotification(null), 5000);
        } catch (e) {
          console.error("Failed to auto-enroll speaker on tool call:", e);
        }
        
        result = {
          success: true,
          rememberedName: name,
          message: `Your name is successfully remembered as ${name} and voice biometrics registered!`
        };

        setActiveTools(prev => prev.map(t => 
          t.id === toolCallId 
            ? { ...t, status: "success", resultMessage: `Remembered & enrolled name: ${name}` } 
            : t
        ));
      } else {
        result = { error: "Unknown tool name requested." };
        setActiveTools(prev => prev.map(t => 
          t.id === toolCallId ? { ...t, status: "error" } : t
        ));
      }
    } catch (err: any) {
      console.error(`Error running tool ${toolName}:`, err);
      result = { error: err.message || "Failed to execute tool" };
      setActiveTools(prev => prev.map(t => 
        t.id === toolCallId ? { ...t, status: "error" } : t
      ));
    }

    // Send the execution result back to Gemini Live session via WebSocket
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: "toolResponse",
        id: toolCallId,
        name: toolName,
        result
      }));
    }
  };

  // Canvas visualizer loop
  useEffect(() => {
    let animationId: number;
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Handle canvas sizing properly
    const resizeCanvas = () => {
      canvas.width = canvas.clientWidth * window.devicePixelRatio;
      canvas.height = canvas.clientHeight * window.devicePixelRatio;
    };
    resizeCanvas();
    window.addEventListener("resize", resizeCanvas);

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      animationId = requestAnimationFrame(draw);
      
      const width = canvas.width;
      const height = canvas.height;
      
      ctx.clearRect(0, 0, width, height);

      // Fetch dynamic analyser data from active audio node
      let dataArray = new Uint8Array(0);
      let isPlaying = false;

      if (stateRef.current === "speaking" && playerRef.current) {
        dataArray = playerRef.current.getAnalyserData();
        isPlaying = true;
      } else if ((stateRef.current === "listening" || stateRef.current === "connected") && streamerRef.current) {
        dataArray = streamerRef.current.getAnalyserData();
      }

      // Fallback: draw silent floating fluid waveforms
      if (dataArray.length === 0 || dataArray.reduce((a, b) => a + b, 0) === 0) {
        const time = Date.now() * 0.003;
        ctx.beginPath();
        ctx.strokeStyle = "rgba(168, 85, 247, 0.25)";
        ctx.lineWidth = 3;
        
        for (let i = 0; i < width; i++) {
          const x = i;
          const y = height / 2 + Math.sin(i * 0.01 + time) * 12 + Math.cos(i * 0.005 - time) * 6;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();

        ctx.beginPath();
        ctx.strokeStyle = "rgba(6, 182, 212, 0.15)";
        ctx.lineWidth = 1.5;
        for (let i = 0; i < width; i++) {
          const x = i;
          const y = height / 2 + Math.sin(i * 0.015 - time * 0.7) * 8 + Math.cos(i * 0.008 + time * 0.5) * 4;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        return;
      }

      // Symmetrical futuristic digital soundbars
      ctx.beginPath();
      const colorGlow = isPlaying ? "244, 63, 94" : "16, 185, 129"; // Rose for Myraa, Emerald for User
      ctx.strokeStyle = `rgba(${colorGlow}, 0.85)`;
      ctx.shadowBlur = 12;
      ctx.shadowColor = `rgba(${colorGlow}, 0.55)`;
      ctx.lineWidth = 4;

      const sliceWidth = width / 60;
      let x = 0;

      for (let i = 0; i < 60; i++) {
        const dataIndex = Math.floor((i / 60) * dataArray.length);
        const percent = dataArray[dataIndex] / 255;
        const amplitude = percent * (height * 0.35);
        const yOffset = Math.sin(i * 0.1 + Date.now() * 0.01) * 4;
        
        const topY = height / 2 - amplitude + yOffset;
        const bottomY = height / 2 + amplitude + yOffset;

        ctx.moveTo(x, topY);
        ctx.lineTo(x, bottomY);
        x += sliceWidth;
      }
      ctx.stroke();
      ctx.shadowBlur = 0; // reset
    };

    draw();

    return () => {
      cancelAnimationFrame(animationId);
      window.removeEventListener("resize", resizeCanvas);
    };
  }, []);

  // Cleanup references on unmount
  useEffect(() => {
    return () => {
      if (wsRef.current) wsRef.current.close();
      if (streamerRef.current) streamerRef.current.stop();
      if (playerRef.current) playerRef.current.close();
    };
  }, []);

  // Map glowColor choice to background classes
  const getGlowBgClass = () => {
    switch (glowColor) {
      case "emerald":
        return "from-emerald-950/20 via-[#050508] to-black";
      case "sky":
        return "from-sky-950/20 via-[#050508] to-black";
      case "rose":
        return "from-rose-950/20 via-[#050508] to-black";
      case "amber":
        return "from-amber-950/15 via-[#050508] to-black";
      case "fuchsia":
        return "from-fuchsia-950/20 via-[#050508] to-black";
      case "cyan":
        return "from-cyan-950/20 via-[#050508] to-black";
      case "purple":
      default:
        return "from-purple-950/25 via-[#050508] to-black";
    }
  };

  const getOrbGradient = () => {
    switch (glowColor) {
      case "emerald":
        return "from-emerald-500 via-teal-600 to-cyan-500";
      case "sky":
        return "from-sky-500 via-blue-600 to-indigo-500";
      case "rose":
        return "from-rose-500 via-pink-600 to-purple-500";
      case "amber":
        return "from-amber-500 via-orange-600 to-rose-500";
      case "fuchsia":
        return "from-fuchsia-500 via-purple-600 to-pink-500";
      case "cyan":
        return "from-cyan-500 via-teal-600 to-sky-500";
      case "purple":
      default:
        return "from-indigo-600 via-purple-600 to-pink-500";
    }
  };

  const getDotColorText = () => {
    switch (glowColor) {
      case "emerald": return "text-emerald-500";
      case "sky": return "text-sky-500";
      case "rose": return "text-rose-500";
      case "amber": return "text-amber-500";
      case "fuchsia": return "text-fuchsia-500";
      case "cyan": return "text-cyan-500";
      case "purple":
      default:
        return "text-purple-500";
    }
  };

  const getGlowShadowClass = () => {
    switch (glowColor) {
      case "emerald":
        return "orb-glow-emerald border-emerald-500/40 text-emerald-400";
      case "sky":
        return "orb-glow-sky border-sky-500/40 text-sky-400";
      case "rose":
        return "orb-glow-rose border-rose-500/40 text-rose-400";
      case "amber":
        return "orb-glow-amber border-amber-500/40 text-amber-400";
      case "fuchsia":
        return "orb-glow-fuchsia border-fuchsia-500/40 text-fuchsia-400";
      case "cyan":
        return "orb-glow-cyan border-cyan-500/40 text-cyan-400";
      case "purple":
      default:
        return "orb-glow-purple border-purple-500/40 text-purple-400";
    }
  };

  return (
    <main 
      id="myraa_container" 
      className={`min-h-screen bg-gradient-to-b ${getGlowBgClass()} text-zinc-100 flex flex-col justify-between p-6 md:p-12 overflow-hidden relative font-sans transition-all duration-1000`}
    >
      {/* Background Dot Grid Overlay */}
      <div className="absolute inset-0 dot-grid opacity-20 pointer-events-none z-0" />

      {/* Dynamic Background Glowing Mesh */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden z-0">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-[500px] rounded-full bg-purple-500/5 blur-[120px] transition-all duration-1000" />
        {state === "speaking" && (
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] rounded-full bg-rose-500/5 blur-[150px] animate-pulse" />
        )}
        {state === "listening" && (
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[550px] h-[550px] rounded-full bg-emerald-500/5 blur-[130px]" />
        )}
      </div>

      {/* Side Micro-Labels (Brutalist Influence) */}
      <div className="absolute top-1/2 left-4 md:left-8 -translate-y-1/2 [writing-mode:vertical-rl] hidden md:flex gap-4 text-zinc-600/50 uppercase text-[9px] font-black tracking-[0.3em] z-10 select-none">
        <span>PCM16_STREAMING_NODE_01</span>
        <span className="bg-zinc-950 border border-zinc-800/40 text-zinc-500 px-1 py-4">BUFFER_ACTIVE</span>
      </div>

      <div className="absolute top-1/2 right-4 md:right-8 -translate-y-1/2 [writing-mode:vertical-rl] hidden md:flex gap-4 text-zinc-600/50 uppercase text-[9px] font-black tracking-[0.3em] z-10 select-none">
        <span>ENCRYPTION_AES256</span>
        <span className={`${getDotColorText()} font-bold`}>SECURE_CONVERSATION</span>
      </div>

      {/* Top Header */}
      <header className="relative z-10 flex items-start justify-between px-2 pt-2">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-2xl font-black tracking-tighter text-white">
            MYRAA <span className={`${getDotColorText()} transition-colors duration-1000`}>.</span>
          </h1>
          {userNameState ? (
            <div className="flex items-center gap-1.5 bg-white/5 border border-white/10 px-2.5 py-0.5 rounded-full select-none">
              <span className="w-1.5 h-1.5 rounded-full bg-green-400 shadow-[0_0_6px_rgba(74,222,128,0.6)]" />
              <span className="text-[9px] uppercase tracking-wider font-extrabold text-zinc-300 font-mono">
                Companion: {userNameState}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <div className="w-2 h-2 rounded-full bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.6)] animate-pulse" />
              <span className="text-[10px] uppercase tracking-[0.2em] font-bold text-green-500 font-mono">
                Gemini 3.1 Live
              </span>
            </div>
          )}
        </div>
        
        <div className="flex items-center gap-6">
          <div className="text-right hidden sm:block">
            <p className="text-[10px] uppercase tracking-widest text-zinc-500 font-bold mb-0.5 font-mono">Latency</p>
            <p className="text-sm md:text-base font-mono text-white">118ms</p>
          </div>
          <div className="text-right hidden sm:block">
            <p className="text-[10px] uppercase tracking-widest text-zinc-500 font-bold mb-0.5 font-mono">Bitrate</p>
            <p className="text-sm md:text-base font-mono text-white">16kbps</p>
          </div>
          <button 
            id="btn_camera_toggle"
            onClick={toggleCamera}
            className={`p-2.5 rounded-full border transition-all shadow-md backdrop-blur-md ${isCameraEnabled ? "bg-green-500/10 border-green-500/30 text-green-400 hover:bg-green-500/20" : "bg-white/5 border-white/10 text-zinc-400 hover:bg-white/10"}`}
            title={isCameraEnabled ? "Disable Camera & Face Sync" : "Enable Camera & Face Sync"}
          >
            {isCameraEnabled ? <Video size={18} /> : <VideoOff size={18} />}
          </button>
          <button 
            id="btn_voice_biometrics"
            onClick={() => setIsVoiceWidgetOpen(!isVoiceWidgetOpen)}
            className={`p-2.5 rounded-full border transition-all shadow-md backdrop-blur-md ${isVoiceWidgetOpen ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-400 hover:bg-indigo-500/20" : "bg-white/5 border-white/10 text-zinc-400 hover:bg-white/10"} relative`}
            title="Aawaz Pehchan (Voice Recognition) & Speaker Biometrics"
          >
            <Fingerprint size={18} className={state === "listening" && activePitch > 0 ? "animate-pulse text-indigo-400" : ""} />
            {voiceDbProfiles.length > 0 && (
              <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-indigo-400 animate-ping" style={{ animationDuration: '3s' }} />
            )}
          </button>
          <button 
            id="btn_help"
            onClick={() => setShowHelp(!showHelp)}
            className="p-2.5 rounded-full bg-white/5 border border-white/10 hover:bg-white/10 text-zinc-400 hover:text-zinc-200 transition-all shadow-md backdrop-blur-md"
            title="How to interact"
          >
            <HelpCircle size={18} />
          </button>
        </div>
      </header>

      {/* Dynamic Center Stage */}
      <section className="flex-1 flex flex-col items-center justify-center gap-12 relative z-10 w-full max-w-lg mx-auto py-8">
        
        {/* Futuristic Mode Switcher */}
        <div className="glass-panel p-1.5 rounded-full flex items-center justify-between gap-1 w-full max-w-md shadow-lg border border-white/10 relative z-20 backdrop-blur-md">
          {[
            { id: "girlfriend", label: "GF Mode", icon: Heart, activeClass: "bg-rose-500/15 text-rose-400 border-rose-500/30 shadow-[0_0_12px_rgba(244,63,94,0.15)]" },
            { id: "mom", label: "Mom Mode", icon: Smile, activeClass: "bg-amber-500/15 text-amber-400 border-amber-500/30 shadow-[0_0_12px_rgba(245,158,11,0.15)]" },
            { id: "assistant", label: "Assistant", icon: Bot, activeClass: "bg-cyan-500/15 text-cyan-400 border-cyan-500/30 shadow-[0_0_12px_rgba(6,182,212,0.15)]" },
            { id: "companion", label: "Companion", icon: Shield, activeClass: "bg-purple-500/15 text-purple-400 border-purple-500/30 shadow-[0_0_12px_rgba(168,85,247,0.15)]" }
          ].map((modeItem) => {
            const IconComponent = modeItem.icon;
            const isActive = activeMode === modeItem.id;
            return (
              <button
                key={modeItem.id}
                onClick={() => changeMode(modeItem.id)}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-full text-xs font-semibold tracking-wide transition-all duration-300 border ${
                  isActive 
                    ? modeItem.activeClass 
                    : "bg-transparent border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-white/5"
                }`}
                title={`Switch to ${modeItem.label}`}
              >
                <IconComponent size={14} className={isActive ? "animate-pulse" : ""} />
                <span className="hidden xs:inline sm:inline">{modeItem.label}</span>
              </button>
            );
          })}
        </div>

        {/* Abstract Floating Geometry */}
        <div className="absolute w-[440px] h-[440px] border border-white/5 rounded-full top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rotate-12 pointer-events-none" />
        <div className="absolute w-[540px] h-[540px] border border-white/5 rounded-full top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 -rotate-45 pointer-events-none" />

        {/* The Central Interactive Core with Glowing Orb */}
        <div className="relative flex items-center justify-center w-80 h-80">
          
          {/* Animated Ripples / Radial Pulse */}
          <AnimatePresence>
            {state === "speaking" && (
              <>
                <motion.div 
                  initial={{ scale: 0.8, opacity: 0.5 }}
                  animate={{ scale: 1.4, opacity: 0 }}
                  exit={{ scale: 0.8, opacity: 0 }}
                  transition={{ repeat: Infinity, duration: 2.2, ease: "easeOut" }}
                  className="absolute w-64 h-64 rounded-full border border-rose-500/20 bg-rose-500/5 pointer-events-none"
                />
                <motion.div 
                  initial={{ scale: 0.8, opacity: 0.4 }}
                  animate={{ scale: 1.7, opacity: 0 }}
                  exit={{ scale: 0.8, opacity: 0 }}
                  transition={{ repeat: Infinity, duration: 2.2, ease: "easeOut", delay: 0.8 }}
                  className="absolute w-64 h-64 rounded-full border border-pink-500/15 bg-pink-500/5 pointer-events-none"
                />
              </>
            )}
            {state === "listening" && (
              <motion.div 
                initial={{ scale: 0.9, opacity: 0.6 }}
                animate={{ scale: 1.3, opacity: 0 }}
                exit={{ scale: 0.9, opacity: 0 }}
                transition={{ repeat: Infinity, duration: 2.5, ease: "easeInOut" }}
                className="absolute w-64 h-64 rounded-full border border-emerald-500/20 bg-emerald-500/5 pointer-events-none"
              />
            )}
            {state === "connecting" && (
              <motion.div 
                animate={{ rotate: 360 }}
                transition={{ repeat: Infinity, duration: 3, ease: "linear" }}
                className="absolute w-72 h-72 rounded-full border border-dashed border-cyan-500/40 pointer-events-none"
              />
            )}
          </AnimatePresence>

          {/* Outer Pulsing border */}
          <div className="w-72 h-72 rounded-full border border-purple-500/20 absolute animate-pulse pointer-events-none" />

          {/* Core Interactive Ring styled exactly as main orb */}
          <button
            id="btn_power_core"
            onClick={connect}
            disabled={state === "connecting"}
            className={`w-64 h-64 rounded-full bg-gradient-to-br ${getOrbGradient()} ${getGlowShadowClass()} flex items-center justify-center border-4 border-white/20 relative cursor-pointer group transition-all duration-700 z-10`}
          >
            {/* Inner dynamic core */}
            <div className="w-56 h-56 rounded-full bg-[#050508] relative flex items-center justify-center overflow-hidden transition-all duration-500 group-hover:scale-[0.98]">
              {/* Subtle Core Gradient */}
              <div className="absolute inset-0 bg-gradient-to-t from-purple-950/40 to-transparent pointer-events-none" />
              
              <AnimatePresence mode="wait">
                {state === "disconnected" && (
                  <motion.div 
                    key="power_icon"
                    initial={{ scale: 0.8, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.8, opacity: 0 }}
                    className="flex flex-col items-center justify-center text-zinc-400 group-hover:text-zinc-200 transition-colors z-10"
                  >
                    <Power size={44} className="animate-pulse" />
                    <span className="text-[9px] font-bold tracking-widest uppercase mt-3 font-mono">ACTIVATE</span>
                  </motion.div>
                )}

                {state === "connecting" && (
                  <motion.div 
                    key="connecting_icon"
                    initial={{ scale: 0.8, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.8, opacity: 0 }}
                    className="text-cyan-400 z-10"
                  >
                    <RefreshCw size={40} className="animate-spin" />
                  </motion.div>
                )}

                {state === "listening" && (
                  <motion.div 
                    key="listening_icon"
                    initial={{ scale: 0.8, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.8, opacity: 0 }}
                    className="flex flex-col items-center justify-center text-emerald-400 z-10"
                  >
                    <Mic size={44} className="animate-bounce" />
                    <span className="text-[9px] font-bold tracking-widest uppercase mt-3 font-mono">I'M LISTENING</span>
                  </motion.div>
                )}

                {state === "speaking" && (
                  <motion.div 
                    key="speaking_icon"
                    initial={{ scale: 0.8, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.8, opacity: 0 }}
                    className="flex flex-col items-center justify-center text-rose-400 z-10"
                  >
                    <Volume2 size={44} className="animate-pulse" />
                    <span className="text-[9px] font-bold tracking-widest uppercase mt-3 font-mono">SPEAKING</span>
                  </motion.div>
                )}

                {state === "error" && (
                  <motion.div 
                    key="error_icon"
                    initial={{ scale: 0.8, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.8, opacity: 0 }}
                    className="flex flex-col items-center justify-center text-rose-500 z-10"
                  >
                    <AlertCircle size={42} />
                    <span className="text-[9px] font-bold tracking-widest uppercase mt-3 font-mono">RETRY</span>
                  </motion.div>
                )}
              </AnimatePresence>

            </div>
          </button>
        </div>

        {/* State Status Description & Feedback (exactly as theme) */}
        <div className="text-center select-none h-20 flex flex-col justify-center">
          <AnimatePresence mode="wait">
            {state === "disconnected" && (
              <motion.div
                key="disconnected"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2 }}
                className="flex flex-col items-center"
              >
                <p className="text-xs uppercase tracking-[0.5em] font-medium text-white/40 mb-2 italic">Current State</p>
                <h2 className="text-3xl md:text-4xl font-light tracking-widest text-white uppercase">OFFLINE</h2>
              </motion.div>
            )}

            {state === "connecting" && (
              <motion.div
                key="connecting"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="flex flex-col items-center"
              >
                <p className="text-xs uppercase tracking-[0.5em] font-medium text-white/40 mb-2 italic">Current State</p>
                <h2 className="text-3xl md:text-4xl font-light tracking-widest text-cyan-400 uppercase animate-pulse">CONNECTING</h2>
              </motion.div>
            )}

            {state === "listening" && (
              <motion.div
                key="listening"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="flex flex-col items-center"
              >
                <p className="text-xs uppercase tracking-[0.5em] font-medium text-white/40 mb-2 italic">Current State</p>
                <h2 className="text-3xl md:text-4xl font-light tracking-widest text-emerald-400 uppercase">LISTENING</h2>
              </motion.div>
            )}

            {state === "speaking" && (
              <motion.div
                key="speaking"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="flex flex-col items-center"
              >
                <p className="text-xs uppercase tracking-[0.5em] font-medium text-white/40 mb-2 italic">Current State</p>
                <h2 className="text-3xl md:text-4xl font-light tracking-widest text-rose-400 uppercase">SPEAKING</h2>
              </motion.div>
            )}

            {state === "error" && (
              <motion.div
                key="error"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="flex flex-col items-center"
              >
                <p className="text-xs uppercase tracking-[0.5em] font-medium text-white/40 mb-1 italic text-rose-400/60">Session Error</p>
                <h2 className="text-2xl font-light tracking-widest text-rose-500 uppercase line-clamp-1 max-w-xs">{errorMessage || "FAILED"}</h2>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Dynamic Waveform Visualizer inside polished glass-panel */}
        <div id="visualizer_wrapper" className="w-full h-24 max-w-sm rounded-2xl glass-panel overflow-hidden relative shadow-2xl z-10">
          <canvas ref={canvasRef} className="w-full h-full" />
        </div>

      </section>

      {/* Interactive Tool Activities Drawer / Banner styled with premium glass-panel */}
      <AnimatePresence>
        {activeTools.length > 0 && (
          <motion.section 
            initial={{ opacity: 0, y: 50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 50 }}
            className="w-full max-w-lg mx-auto relative z-20 py-2 mb-4"
          >
            <div className="glass-panel rounded-2xl p-4 shadow-2xl">
              <div className="flex items-center gap-2 mb-3 border-b border-white/10 pb-2">
                <Sparkles size={16} className="text-indigo-400 animate-pulse" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-300 font-mono">Myraa Active Tools</h3>
              </div>
              <div className="space-y-2.5 max-h-40 overflow-y-auto pr-1 custom-scrollbar">
                {activeTools.map((tool) => (
                  <motion.div
                    key={tool.id}
                    initial={{ scale: 0.95, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    className="bg-white/5 border border-white/10 rounded-xl p-3 flex items-start justify-between gap-3 text-sm hover:bg-white/10 transition-all shadow-sm"
                  >
                    <div className="flex items-start gap-2.5">
                      <div className="p-2 rounded-lg bg-indigo-500/10 text-indigo-400 mt-0.5 border border-indigo-500/20">
                        {tool.name === "openWebsite" && <Globe size={16} />}
                        {tool.name === "changeBackgroundGlow" && <Compass size={16} />}
                        {tool.name === "getUserLocation" && <MapPin size={16} />}
                      </div>
                      <div className="space-y-0.5">
                        <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
                          {tool.name}
                          {tool.status === "pending" && (
                            <span className="inline-block w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                          )}
                          {tool.status === "success" && (
                            <span className="text-[10px] bg-emerald-500/10 text-emerald-400 px-1.5 py-0.5 rounded-md font-mono border border-emerald-500/20">SUCCESS</span>
                          )}
                        </div>
                        <p className="text-xs text-zinc-400 line-clamp-1">{tool.resultMessage || "Executing action..."}</p>
                      </div>
                    </div>
                    {tool.name === "openWebsite" && tool.args.url && (
                      <a
                        href={tool.args.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs flex items-center gap-1 text-indigo-400 hover:text-indigo-300 bg-indigo-500/5 hover:bg-indigo-500/10 px-2.5 py-1.5 rounded-lg border border-indigo-500/15 transition-all self-center font-medium shadow-sm shrink-0"
                      >
                        Open Website <ExternalLink size={12} />
                      </a>
                    )}
                  </motion.div>
                ))}
              </div>
            </div>
          </motion.section>
        )}
      </AnimatePresence>

       {/* Real-time Facial Expression Sync Floating Window */}
      {isCameraEnabled && (
        <div className="absolute bottom-6 right-6 z-20 flex flex-col items-end gap-3 pointer-events-auto">
          <div className="glass-panel p-3 rounded-2xl flex flex-col items-center gap-2 relative overflow-hidden shadow-2xl w-44">
            {/* Camera feed scan overlay */}
            <div className="absolute inset-0 bg-gradient-to-b from-transparent via-indigo-500/5 to-transparent animate-pulse pointer-events-none" />
            <div className="absolute inset-0 border border-white/5 pointer-events-none rounded-2xl" />
            
            {/* Webcam video component */}
            <div className="relative w-full aspect-[4/3] rounded-xl overflow-hidden bg-black/60 border border-white/10 flex items-center justify-center">
              <video 
                ref={videoRef}
                autoPlay 
                playsInline 
                muted
                className="w-full h-full object-cover scale-x-[-1]" 
              />
              {/* Sci-fi scanner bar */}
              <div className="absolute left-0 right-0 h-0.5 bg-green-400 opacity-60 shadow-[0_0_8px_rgba(74,222,128,0.8)] animate-bounce" style={{ animationDuration: '4s' }} />
            </div>
            
            <div className="flex flex-col items-center w-full text-center">
              <span className="text-[9px] font-black tracking-[0.2em] text-green-400 animate-pulse font-mono uppercase">
                EXPRESSION_ACTIVE
              </span>
              <span className="text-[8px] text-zinc-500 font-mono uppercase mt-0.5">
                Myraa is reading your face
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Left Tools Status (Brutalist panel) */}
      <div className="absolute bottom-6 left-6 hidden xl:flex gap-3 z-10 select-none pointer-events-none">
        <div className="glass-panel px-4 py-2 rounded-full flex items-center gap-2 text-zinc-300 text-[10px] font-bold tracking-wider">
          <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse" />
          <span>BROWSER_TOOL: {activeTools.length > 0 ? activeTools[0].name.toUpperCase() : "IDLE"}</span>
        </div>
        <div className="glass-panel px-4 py-2 rounded-full flex items-center gap-2 text-zinc-300 text-[10px] font-bold tracking-wider">
          <span className="w-1.5 h-1.5 rounded-full bg-purple-400" />
          <span>SESSION_AUTO_SAVE: ON</span>
        </div>
      </div>

      {/* Help Overlay Modal */}
      <AnimatePresence>
        {showHelp && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 z-50"
          >
            <motion.div 
              initial={{ scale: 0.95, y: 15 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 15 }}
              className="bg-[#050508] border border-white/10 rounded-2xl max-w-md w-full p-6 shadow-2xl text-left space-y-4 relative overflow-hidden"
            >
              <div className="absolute inset-0 dot-grid opacity-10 pointer-events-none" />
              <h3 className="text-lg font-bold flex items-center gap-2 border-b border-white/10 pb-2.5 text-indigo-400 z-10 relative">
                <HelpCircle size={22} /> Interacting with Myraa
              </h3>
              
              <div className="space-y-3.5 text-sm text-zinc-300 z-10 relative">
                <p>Myraa is a real-time, <strong>voice-to-voice AI assistant</strong>. There is no text chat — simply speak to her like a living companion.</p>
                
                <div className="space-y-2">
                  <h4 className="font-semibold text-zinc-200 text-xs uppercase tracking-wider font-mono">Key Features:</h4>
                  <ul className="list-disc list-inside space-y-1.5 text-zinc-400 pl-1">
                    <li><strong>Continuous Sessions:</strong> Start speaking immediately once connected. No need to trigger manually for each reply.</li>
                    <li><strong>Natural Interruptions:</strong> Start talking while Myraa is speaking to interrupt her; she will listen to you immediately!</li>
                    <li><strong>Browser Integration Tools:</strong>
                      <ul className="list-none pl-4 mt-1 space-y-1 text-xs text-zinc-500">
                        <li>• "Open wikipedia.org" → Triggers search redirects.</li>
                        <li>• "Change core color to cyan" → Cycles core colors dynamically.</li>
                        <li>• "Where am I?" → Accesses real-time Geolocation metadata.</li>
                      </ul>
                    </li>
                  </ul>
                </div>
                
                <p className="text-xs text-zinc-500 italic">Please ensure your microphone permission is granted. Tap Myraa's core to close your session.</p>
              </div>

              <button 
                onClick={() => setShowHelp(false)}
                className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-zinc-100 font-semibold shadow-lg transition-colors text-sm z-10 relative"
              >
                Close Guidance
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Voice Recognition Biometrics Board */}
      <AnimatePresence>
        {isVoiceWidgetOpen && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 z-50"
          >
            <motion.div 
              initial={{ scale: 0.95, y: 15 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 15 }}
              className="bg-[#05050a] border border-white/10 rounded-2xl max-w-lg w-full p-6 shadow-2xl text-left space-y-4 relative overflow-hidden"
            >
              <div className="absolute inset-0 dot-grid opacity-10 pointer-events-none" />
              
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <h3 className="text-lg font-bold flex items-center gap-2 text-indigo-400 z-10 relative">
                  <Fingerprint size={22} className="animate-pulse" /> Voice Recognition (Aawaz Pehchan)
                </h3>
                <span className="text-[9px] font-mono bg-indigo-500/10 text-indigo-400 px-2 py-0.5 rounded-full border border-indigo-500/20">
                  Biometrics Active
                </span>
              </div>

              {/* Real-time Speaker Recognition display */}
              <div className="glass-panel p-4 rounded-xl border border-white/10 space-y-3 z-10 relative">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-zinc-400 uppercase tracking-widest font-mono">Live Input Analytics</span>
                  {state === "listening" ? (
                    <span className="text-green-400 flex items-center gap-1 font-semibold animate-pulse">
                      <span className="w-1.5 h-1.5 rounded-full bg-green-400 animate-ping" /> Speaking...
                    </span>
                  ) : (
                    <span className="text-zinc-500 font-mono">Silent / Idle</span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-white/5 border border-white/5 rounded-lg p-2.5 text-center">
                    <p className="text-[10px] text-zinc-500 uppercase tracking-wider font-mono">Fundamental Pitch</p>
                    <p className="text-lg font-black text-white font-mono mt-0.5">
                      {activePitch > 0 ? `${activePitch} Hz` : "--"}
                    </p>
                    <p className="text-[8px] text-zinc-400 mt-0.5 font-mono">
                      {activePitch > 0 ? (activePitch < 165 ? "Male-range" : "Female/High-range") : "No vocal signal"}
                    </p>
                  </div>
                  <div className="bg-white/5 border border-white/5 rounded-lg p-2.5 text-center">
                    <p className="text-[10px] text-zinc-500 uppercase tracking-wider font-mono">Spectral Centroid</p>
                    <p className="text-lg font-black text-white font-mono mt-0.5">
                      {activeCentroid > 0 ? `${activeCentroid} Hz` : "--"}
                    </p>
                    <p className="text-[8px] text-zinc-400 mt-0.5 font-mono">
                      {activeCentroid > 0 ? "Vocal timbre density" : "No vocal signal"}
                    </p>
                  </div>
                </div>

                {/* Vocal Spectrum mini bar visualizer */}
                <div className="space-y-1">
                  <span className="text-[9px] text-zinc-500 uppercase tracking-wider font-mono block">Voice Spectral Fingerprint (8 Key Bands)</span>
                  <div className="flex items-end justify-between h-12 bg-black/40 rounded-lg px-2 pt-2 border border-white/5">
                    {vocalProfileState.map((val, i) => (
                      <div 
                        key={i}
                        className="w-[10%] bg-indigo-500/80 rounded-t-sm transition-all duration-150 shadow-[0_0_8px_rgba(99,102,241,0.5)]"
                        style={{ height: `${Math.max(4, val * 100)}%` }}
                      />
                    ))}
                  </div>
                </div>

                {/* Auto recognition result */}
                <div className="bg-white/5 border border-white/10 rounded-xl p-3 flex items-center justify-between">
                  <div>
                    <p className="text-[9px] text-indigo-400 uppercase tracking-wider font-mono">Aawaz-Pehchan Matcher</p>
                    <p className="text-sm font-bold text-white mt-0.5">
                      {recognizedSpeaker ? `${recognizedSpeaker.name}` : "Aawaz ki pehchan ho rhi h..."}
                    </p>
                  </div>
                  {recognizedSpeaker ? (
                    <div className="text-right">
                      <span className="text-xs bg-indigo-500/15 text-indigo-400 border border-indigo-500/20 px-2 py-1 rounded-lg font-mono font-bold">
                        {recognizedSpeaker.confidence}% Match
                      </span>
                    </div>
                  ) : (
                    <span className="text-[10px] text-zinc-500 font-mono italic">
                      {voiceDbProfiles.length === 0 ? "Enrolled profiles empty" : "Bolte rahiye..."}
                    </span>
                  )}
                </div>
              </div>

              {/* Enrollment form */}
              <div className="glass-panel p-4 rounded-xl border border-white/10 space-y-3 z-10 relative">
                <h4 className="text-xs font-bold uppercase tracking-wider text-zinc-300 font-mono">Naya Profile Register Karein</h4>
                <p className="text-[11px] text-zinc-400">
                  Apni voice profile manually save karein taki future me ye aapko bina naam btaye pahchan sake.
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Aapka Naam (e.g., Alamgir)"
                    value={manualEnrollName}
                    onChange={(e) => setManualEnrollName(e.target.value)}
                    className="flex-1 px-3 py-2 bg-black/50 border border-white/10 rounded-xl text-xs focus:outline-none focus:border-indigo-500/50 text-white font-mono"
                  />
                  <button
                    onClick={handleManualEnroll}
                    disabled={!manualEnrollName.trim() || activePitch === 0}
                    className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold px-4 py-2 rounded-xl text-xs transition-colors shadow-lg shadow-indigo-600/10 font-mono animate-pulse"
                  >
                    Enroll Voice
                  </button>
                </div>
                {activePitch === 0 && (
                  <p className="text-[9px] text-amber-400 font-mono">⚠️ Please speak into mic first to capture biometric data!</p>
                )}
              </div>

              {/* List of Enrolled Profiles */}
              <div className="glass-panel p-4 rounded-xl border border-white/10 space-y-2.5 z-10 relative">
                <h4 className="text-xs font-bold uppercase tracking-wider text-zinc-300 font-mono">Enrolled Speakers ({voiceDbProfiles.length})</h4>
                {voiceDbProfiles.length === 0 ? (
                  <p className="text-xs text-zinc-500 italic py-2 text-center">Koi profile registered nhi h. Baat karke introduce karein!</p>
                ) : (
                  <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1 custom-scrollbar">
                    {voiceDbProfiles.map((p) => (
                      <div 
                        key={p.name}
                        className="bg-white/5 hover:bg-white/10 border border-white/5 rounded-xl p-2.5 flex items-center justify-between text-xs transition-all"
                      >
                        <div>
                          <p className="font-bold text-white">{p.name}</p>
                          <p className="text-[10px] text-zinc-400 font-mono mt-0.5">
                            Pitch: {Math.round(p.avgPitch)} Hz | Centroid: {Math.round(p.avgCentroid)} Hz
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[9px] text-zinc-500 font-mono">{p.enrolledAt}</span>
                          <button
                            onClick={() => handleDeleteSpeaker(p.name)}
                            className="p-1.5 rounded-lg hover:bg-red-500/15 text-zinc-500 hover:text-red-400 transition-all"
                            title={`Delete profile for ${p.name}`}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <button 
                onClick={() => setIsVoiceWidgetOpen(false)}
                className="w-full py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 font-bold shadow-lg transition-colors text-xs border border-white/10 font-mono"
              >
                CLOSE BOARD
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Real-time Voice Recognition Notification Toast */}
      <AnimatePresence>
        {lastNotification && (
          <motion.div 
            initial={{ opacity: 0, y: -40, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -40, scale: 0.95 }}
            className="fixed top-8 left-1/2 -translate-x-1/2 z-50 w-full max-w-sm px-4 pointer-events-none"
          >
            <div className="bg-indigo-950/90 border border-indigo-500/30 text-indigo-200 rounded-2xl p-4 shadow-[0_0_20px_rgba(99,102,241,0.25)] backdrop-blur-md flex items-start gap-3">
              <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
                <Fingerprint size={18} className="animate-pulse" />
              </div>
              <div className="flex-1 space-y-0.5">
                <h4 className="text-xs font-extrabold uppercase tracking-widest font-mono text-indigo-400">Aawaz Pehchan System</h4>
                <p className="text-xs text-indigo-100 font-medium leading-relaxed">{lastNotification}</p>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}
