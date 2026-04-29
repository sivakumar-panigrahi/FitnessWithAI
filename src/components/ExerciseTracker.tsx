import { useState, useRef, useEffect, useCallback } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Camera, CameraOff, Play, Square, RotateCcw, Activity,
  CheckCircle2, Zap, AlertCircle, Loader2, Maximize, Minimize
} from 'lucide-react';
import { toast } from 'sonner';
import { PoseLandmarker, FilesetResolver, NormalizedLandmark } from '@mediapipe/tasks-vision';
import {
  calculateAngle, calculateHipDeviation, calculateBodyAngle,
  POSE_LANDMARKS, POSE_CONNECTIONS, RepState
} from '@/lib/poseUtils';
import { ExerciseReport, calculateCaloriesBurned } from './ExerciseReport';

interface ExerciseTrackerProps {
  onSaveReps?: (exercise: string, reps: number) => void;
}

type ExerciseType = 'squats' | 'pushups' | 'planks';

interface ExerciseConfig {
  name: string;
  icon: string;
  description: string;
  tips: string[];
  type: 'reps' | 'hold';
  primaryJoints: number[][];
  downThreshold?: number;
  upThreshold?: number;
}

const EXERCISE_CONFIGS: Record<ExerciseType, ExerciseConfig> = {
  squats: {
    name: 'Squats',
    icon: '🏋️',
    type: 'reps',
    description: 'Stand with feet shoulder-width apart, bend knees to lower your body',
    tips: ['Keep back straight', 'Knees track over toes', 'Go down below 125°'],
    primaryJoints: [
      [POSE_LANDMARKS.LEFT_HIP, POSE_LANDMARKS.LEFT_KNEE, POSE_LANDMARKS.LEFT_ANKLE],
      [POSE_LANDMARKS.RIGHT_HIP, POSE_LANDMARKS.RIGHT_KNEE, POSE_LANDMARKS.RIGHT_ANKLE]
    ],
    downThreshold: 125,
    upThreshold: 155,
  },
  pushups: {
    name: 'Push-ups',
    icon: '💪',
    type: 'reps',
    description: 'Start in plank position, lower your body, then push back up',
    tips: ['Keep core tight', 'Elbows at 45-degree angle', 'Fully extend arms'],
    primaryJoints: [
      [POSE_LANDMARKS.LEFT_SHOULDER, POSE_LANDMARKS.LEFT_ELBOW, POSE_LANDMARKS.LEFT_WRIST],
      [POSE_LANDMARKS.RIGHT_SHOULDER, POSE_LANDMARKS.RIGHT_ELBOW, POSE_LANDMARKS.RIGHT_WRIST]
    ],
    downThreshold: 120,
    upThreshold: 155,
  },
  planks: {
    name: 'Planks',
    icon: '🧘',
    type: 'hold',
    description: 'Maintain a perfectly straight horizontal line from shoulders to ankles',
    tips: ['Don\'t let hips sag', 'Don\'t pike hips in the air', 'Keep head neutral'],
    primaryJoints: [
      [POSE_LANDMARKS.LEFT_SHOULDER, POSE_LANDMARKS.LEFT_HIP, POSE_LANDMARKS.LEFT_ANKLE],
      [POSE_LANDMARKS.RIGHT_SHOULDER, POSE_LANDMARKS.RIGHT_HIP, POSE_LANDMARKS.RIGHT_ANKLE]
    ],
  }
};

const ANGLE_BUFFER_SIZE = 5;

export function ExerciseTracker({ onSaveReps }: ExerciseTrackerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const poseLandmarkerRef = useRef<PoseLandmarker | null>(null);
  const animationRef = useRef<number | null>(null);

  const [isCameraOn, setIsCameraOn] = useState(false);
  const [isTracking, setIsTracking] = useState(false);
  const [isModelLoading, setIsModelLoading] = useState(false);
  const [isModelReady, setIsModelReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [selectedExercise, setSelectedExercise] = useState<ExerciseType>('squats');

  // Scoring States
  const [repCount, setRepCount] = useState(0);
  const [holdSeconds, setHoldSeconds] = useState(0);

  const [sessionHistory, setSessionHistory] = useState<Array<{ exercise: string; reps: number; timestamp: Date }>>([]);
  const [elapsedTime, setElapsedTime] = useState(0);
  const [currentAngle, setCurrentAngle] = useState<number | null>(null);
  const [repState, setRepState] = useState<RepState>('ready');
  const [formQuality, setFormQuality] = useState<'good' | 'bad'>('good');
  const [feedback, setFeedback] = useState('Position yourself in frame');
  const [poseDetected, setPoseDetected] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [sessionData, setSessionData] = useState<any>(null);

  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const lastRepTimeRef = useRef<number>(0);
  const repStateRef = useRef<RepState>('ready');
  const downPositionHoldTime = useRef<number>(0);
  const upPositionHoldTime = useRef<number>(0);

  const holdAccumulatorMs = useRef<number>(0);
  const lastFrameTimeMs = useRef<number>(0);

  const goodFormFrames = useRef(0);
  const totalFrames = useRef(0);
  const angleBuffer = useRef<number[]>([]);

  // --- FULLSCREEN LOGIC RE-ADDED ---
  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    try {
      if (!document.fullscreenElement) {
        await containerRef.current.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch (error) {
      console.error('Fullscreen error:', error);
      toast.error('Fullscreen not supported by your browser');
    }
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);
  // ----------------------------------

  const initializePoseLandmarker = async () => {
    setIsModelLoading(true);
    try {
      const vision = await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm');
      const poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
          delegate: 'GPU'
        },
        runningMode: 'VIDEO',
        numPoses: 1
      });
      poseLandmarkerRef.current = poseLandmarker;
      setIsModelReady(true);
      setIsModelLoading(false);
      toast.success('AI Pose Detection ready!');
    } catch (error) {
      console.error(error);
      setIsModelLoading(false);
      toast.error('Failed to load pose detection model');
    }
  };

  const startCamera = async () => {
    try {
      if (!isModelReady && !isModelLoading) await initializePoseLandmarker();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setIsCameraOn(true);
      }
    } catch (error) {
      toast.error('Camera access denied.');
    }
  };

  const stopCamera = () => {
    if (videoRef.current?.srcObject) {
      (videoRef.current.srcObject as MediaStream).getTracks().forEach(t => t.stop());
      videoRef.current.srcObject = null;
    }
    setIsCameraOn(false);
    stopTracking();
  };

  const drawSkeleton = useCallback((ctx: CanvasRenderingContext2D, landmarks: NormalizedLandmark[], width: number, height: number, isGoodForm: boolean) => {
    ctx.lineWidth = 4;
    ctx.strokeStyle = isGoodForm ? '#22c55e' : '#ef4444';
    ctx.fillStyle = isGoodForm ? '#22c55e' : '#ef4444';

    for (const [startIdx, endIdx] of POSE_CONNECTIONS) {
      const start = landmarks[startIdx], end = landmarks[endIdx];
      if (start?.visibility! > 0.5 && end?.visibility! > 0.5) {
        ctx.beginPath();
        ctx.moveTo(start.x * width, start.y * height);
        ctx.lineTo(end.x * width, end.y * height);
        ctx.stroke();
      }
    }

    for (const landmark of landmarks) {
      if (landmark?.visibility! > 0.5) {
        ctx.beginPath();
        ctx.arc(landmark.x * width, landmark.y * height, 5, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  }, []);

  const evaluatePlank = useCallback((landmarks: NormalizedLandmark[]) => {
    const L = POSE_LANDMARKS;
    const shoulder = {
      x: (landmarks[L.LEFT_SHOULDER].x + landmarks[L.RIGHT_SHOULDER].x) / 2,
      y: (landmarks[L.LEFT_SHOULDER].y + landmarks[L.RIGHT_SHOULDER].y) / 2,
      z: 0
    };
    const hip = {
      x: (landmarks[L.LEFT_HIP].x + landmarks[L.RIGHT_HIP].x) / 2,
      y: (landmarks[L.LEFT_HIP].y + landmarks[L.RIGHT_HIP].y) / 2,
      z: 0
    };
    const ankle = {
      x: (landmarks[L.LEFT_ANKLE].x + landmarks[L.RIGHT_ANKLE].x) / 2,
      y: (landmarks[L.LEFT_ANKLE].y + landmarks[L.RIGHT_ANKLE].y) / 2,
      z: 0
    };

    const bodyAngle = calculateBodyAngle(shoulder, ankle);
    if (bodyAngle > 35) {
      setFormQuality('bad');
      setFeedback('Get horizontal! You are standing up.');
      return false;
    }

    const hipDev = calculateHipDeviation(shoulder, hip, ankle);
    const HIP_THR = 0.06;

    if (hipDev < -HIP_THR) {
      setFormQuality('bad');
      setFeedback('Lower your hips! (Piking)');
      return false;
    } else if (hipDev > HIP_THR) {
      setFormQuality('bad');
      setFeedback('Raise your hips! (Sagging)');
      return false;
    }

    setFormQuality('good');
    setFeedback('Perfect Plank! Hold it right there.');
    return true;
  }, []);

  const detectRep = useCallback((angle: number) => {
    const config = EXERCISE_CONFIGS[selectedExercise];
    if (config.type !== 'reps') return;

    const { downThreshold, upThreshold } = config as any;
    const now = Date.now();
    const isInDownZone = angle <= downThreshold;
    const isInUpZone = angle >= upThreshold;

    setFormQuality((isInDownZone || isInUpZone) ? 'good' : 'bad');

    if (repStateRef.current === 'ready') {
      if (isInDownZone) {
        downPositionHoldTime.current++;
        if (downPositionHoldTime.current >= 2) {
          repStateRef.current = 'down'; setRepState('down');
          setFeedback(`✓ Down! Now stand up (above ${upThreshold}°)`);
        }
      } else {
        setFeedback(`Go lower! Below ${downThreshold}°`);
        downPositionHoldTime.current = 0;
      }
    } else if (repStateRef.current === 'down') {
      if (isInUpZone) {
        upPositionHoldTime.current++;
        if (upPositionHoldTime.current >= 2 && now - lastRepTimeRef.current > 600) {
          setRepCount(p => p + 1);
          setFeedback('✓ REP COUNTED! 🎯 Go down again');
          lastRepTimeRef.current = now;
          repStateRef.current = 'ready'; setRepState('ready');
          downPositionHoldTime.current = 0; upPositionHoldTime.current = 0;
        }
      } else if (isInDownZone) {
        setFeedback(`Now stand up! Above ${upThreshold}°`);
      }
    }
  }, [selectedExercise]);

  const processFrame = useCallback(() => {
    if (!videoRef.current || !canvasRef.current || !poseLandmarkerRef.current || !isTracking) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx || video.videoWidth === 0) {
      animationRef.current = requestAnimationFrame(processFrame);
      return;
    }

    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    try {
      const nowMs = performance.now();
      const results = poseLandmarkerRef.current.detectForVideo(video, nowMs);

      const deltaMs = lastFrameTimeMs.current === 0 ? 0 : nowMs - lastFrameTimeMs.current;
      lastFrameTimeMs.current = nowMs;

      if (results.landmarks && results.landmarks.length > 0) {
        const landmarks = results.landmarks[0];
        setPoseDetected(true);
        totalFrames.current++;

        const config = EXERCISE_CONFIGS[selectedExercise];
        let isGoodForm = false;

        if (config.type === 'reps') {
          const L = POSE_LANDMARKS;
          let angles = [];
          for (const [a, b, c] of config.primaryJoints) {
            if (landmarks[a] && landmarks[b] && landmarks[c]) {
              angles.push(calculateAngle(landmarks[a], landmarks[b], landmarks[c]));
            }
          }
          if (angles.length > 0) {
            const rawAngle = angles.reduce((acc, v) => acc + v, 0) / angles.length;
            angleBuffer.current.push(rawAngle);
            if (angleBuffer.current.length > ANGLE_BUFFER_SIZE) angleBuffer.current.shift();
            const smoothed = angleBuffer.current.reduce((a, b) => a + b, 0) / angleBuffer.current.length;
            setCurrentAngle(Math.round(smoothed));

            detectRep(smoothed);
            isGoodForm = formQuality === 'good';
          }
        } else {
          isGoodForm = evaluatePlank(landmarks);
          if (isGoodForm) {
            holdAccumulatorMs.current += deltaMs;
            if (holdAccumulatorMs.current >= 1000) {
              setHoldSeconds(prev => prev + 1);
              holdAccumulatorMs.current -= 1000;
            }
          }
        }

        if (isGoodForm) goodFormFrames.current++;
        drawSkeleton(ctx, landmarks, canvas.width, canvas.height, isGoodForm);

      } else {
        setPoseDetected(false);
        setFeedback('Position your full body in frame');
        lastFrameTimeMs.current = 0;
      }
    } catch (error) { console.error('Pose error:', error); }

    animationRef.current = requestAnimationFrame(processFrame);
  }, [isTracking, selectedExercise, detectRep, drawSkeleton, evaluatePlank, formQuality]);

  const startTracking = () => {
    setIsTracking(true); setRepCount(0); setHoldSeconds(0); setElapsedTime(0);
    setRepState('ready'); repStateRef.current = 'ready';
    holdAccumulatorMs.current = 0; lastFrameTimeMs.current = 0;
    goodFormFrames.current = 0; totalFrames.current = 0;
    setFeedback('Get into starting position');
    timerRef.current = setInterval(() => setElapsedTime(p => p + 1), 1000);
  };

  const stopTracking = () => {
    setIsTracking(false);
    if (animationRef.current) cancelAnimationFrame(animationRef.current);
    if (timerRef.current) clearInterval(timerRef.current);
    if (canvasRef.current) canvasRef.current.getContext('2d')?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);

    const isHold = EXERCISE_CONFIGS[selectedExercise].type === 'hold';
    const finalScore = isHold ? holdSeconds : repCount;

    if (finalScore > 0) {
      setSessionHistory(p => [{ exercise: EXERCISE_CONFIGS[selectedExercise].name, reps: finalScore, timestamp: new Date() }, ...p]);
      if (onSaveReps) onSaveReps(selectedExercise, finalScore);
      setSessionData({
        exercise: EXERCISE_CONFIGS[selectedExercise].name,
        reps: finalScore,
        duration: elapsedTime,
        avgFormQuality: totalFrames.current > 0 ? Math.round((goodFormFrames.current / totalFrames.current) * 100) : 0,
        caloriesBurned: calculateCaloriesBurned(selectedExercise as any, finalScore),
      });
      setShowReport(true);
    }
  };

  const resetCounter = () => {
    setRepCount(0); setHoldSeconds(0); setElapsedTime(0); setRepState('ready');
    setFeedback('Get into starting position');
  };

  useEffect(() => {
    if (isTracking && isCameraOn && isModelReady) processFrame();
    return () => { if (animationRef.current) cancelAnimationFrame(animationRef.current); };
  }, [isTracking, isCameraOn, isModelReady, processFrame]);

  useEffect(() => {
    return () => stopCamera();
  }, []);

  const currentConfig = EXERCISE_CONFIGS[selectedExercise];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h3 className="text-xl font-display font-semibold text-foreground flex items-center gap-2">
          <Activity className="w-5 h-5 text-primary" />
          AI Exercise Tracker
        </h3>
        <Badge className="bg-primary/20 text-primary border-primary/30">
          <Zap className="w-3 h-3 mr-1" /> Pose Detection
        </Badge>
      </div>

      <div className={`grid gap-6 ${isFullscreen ? '' : 'lg:grid-cols-3'}`}>
        <div ref={containerRef} className={`${isFullscreen ? 'fixed inset-0 z-50 bg-black flex flex-col justify-center' : 'lg:col-span-2'} space-y-4`}>
          <Card className={`bg-card/50 backdrop-blur-sm border-border/50 overflow-hidden ${isFullscreen ? 'h-[100vh] w-[100vw] rounded-none border-0' : ''}`}>
            <CardContent className={`p-0 relative ${isFullscreen ? 'h-full w-full' : ''}`}>
              <div className={`relative bg-muted flex items-center justify-center overflow-hidden ${isFullscreen ? 'h-full w-full' : 'aspect-video'}`}>
                <video ref={videoRef} className="absolute inset-0 w-full h-full object-cover" playsInline muted style={{ transform: 'scaleX(-1)' }} />
                <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-cover pointer-events-none" style={{ transform: 'scaleX(-1)' }} />

                {!isCameraOn && (
                  <div className="text-center z-10">
                    <Button onClick={startCamera} className="gradient-hero text-primary-foreground shadow-glow" disabled={isModelLoading}>
                      {isModelLoading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Camera className="w-4 h-4 mr-2" />}
                      {isModelLoading ? 'Loading AI Model...' : 'Enable Camera'}
                    </Button>
                  </div>
                )}

                {isCameraOn && (
                  <>
                    {/* --- MAXIMIZE / MINIMIZE BUTTON --- */}
                    <div className="absolute top-4 right-4 z-10">
                      <Button
                        onClick={toggleFullscreen}
                        variant="outline"
                        size="icon"
                        className="bg-background/90 backdrop-blur-sm border-border/50 hover:bg-background shadow-lg"
                      >
                        {isFullscreen ? (
                          <Minimize className="w-4 h-4 text-foreground" />
                        ) : (
                          <Maximize className="w-4 h-4 text-foreground" />
                        )}
                      </Button>
                    </div>

                    <div className="absolute top-4 left-4 z-10">
                      <div className={`bg-background/90 backdrop-blur-sm rounded-2xl p-4 border-2 transition-all duration-200 ${formQuality === 'bad' ? 'border-destructive' : 'border-success'}`}>
                        <p className={`text-5xl font-display font-bold ${formQuality === 'bad' ? 'text-destructive' : 'text-success'}`}>
                          {currentConfig.type === 'reps' ? repCount : holdSeconds}
                        </p>
                        <p className="text-sm text-muted-foreground">{currentConfig.type === 'reps' ? 'Reps' : 'Seconds'}</p>
                      </div>
                    </div>

                    <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-10">
                      {isTracking && (
                        <div className={`px-6 py-3 rounded-full backdrop-blur-sm border-2 transition-all ${formQuality === 'good' ? 'bg-success/20 border-success/50 text-success' : 'bg-destructive/20 border-destructive/50 text-destructive'}`}>
                          <p className="text-sm font-medium whitespace-nowrap">{feedback}</p>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              {isCameraOn && (
                <div className={`p-4 bg-muted/30 border-t border-border/50 ${isFullscreen ? 'absolute bottom-0 left-0 right-0 bg-background/80 backdrop-blur-md' : ''}`}>
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    <Select value={selectedExercise} onValueChange={(v: ExerciseType) => { setSelectedExercise(v); if (!isTracking) resetCounter(); }} disabled={isTracking}>
                      <SelectTrigger className="w-44 bg-muted/50"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Object.entries(EXERCISE_CONFIGS).map(([key, config]) => (
                          <SelectItem key={key} value={key}>
                            <span className="flex items-center gap-2"><span>{config.icon}</span><span>{config.name}</span></span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <div className="flex items-center gap-2">
                      {!isTracking ? (
                        <Button onClick={startTracking} className="gradient-hero" disabled={!isModelReady}><Play className="w-4 h-4 mr-2" /> Start</Button>
                      ) : (
                        <Button onClick={stopTracking} variant="destructive"><Square className="w-4 h-4 mr-2" /> Stop & Save</Button>
                      )}
                      <Button onClick={stopCamera} variant="outline" size="icon"><CameraOff className="w-4 h-4" /></Button>
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Sidebar Info - Hidden when Fullscreen */}
        {!isFullscreen && (
          <div className="space-y-4">
            <Card className="bg-card/50 border-border/50">
              <CardHeader className="pb-2"><CardTitle className="text-base font-medium">{currentConfig.icon} {currentConfig.name} Form Guide</CardTitle></CardHeader>
              <CardContent>
                <ul className="space-y-2">
                  {currentConfig.tips.map((tip, idx) => (
                    <li key={idx} className="text-sm text-muted-foreground flex items-start gap-2"><CheckCircle2 className="w-4 h-4 text-success flex-shrink-0" />{tip}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        )}
      </div>

      {sessionData && <ExerciseReport isOpen={showReport} onClose={() => setShowReport(false)} sessionData={sessionData} />}
    </div>
  );
}