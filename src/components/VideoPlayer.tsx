// src/components/VideoPlayer.tsx
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, AlertCircle, Loader2 } from 'lucide-react';

// A universally safe fallback video (Yoga with Adriene - usually allows embedding)
const SAFE_BACKUP_VIDEO_ID = 'v7AYKMP6rOE';

// Extend Window interface for YouTube API
declare global {
    interface Window {
        YT: any;
        onYouTubeIframeAPIReady: () => void;
    }
}

export function VideoPlayer({ videoId, title }: { videoId: string; title: string }) {
    const [currentId, setCurrentId] = useState(videoId);
    const [hasCriticalError, setHasCriticalError] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const containerRef = useRef<HTMLDivElement>(null);
    const playerRef = useRef<any>(null);

    // Reset state if the parent passes a new videoId
    useEffect(() => {
        setCurrentId(videoId);
        setHasCriticalError(false);
        setIsLoading(true);
    }, [videoId]);

    useEffect(() => {
        // 1. Load the YouTube IFrame API script dynamically
        if (!window.YT) {
            const tag = document.createElement('script');
            tag.src = 'https://www.youtube.com/iframe_api';
            const firstScriptTag = document.getElementsByTagName('script')[0];
            firstScriptTag.parentNode?.insertBefore(tag, firstScriptTag);
        }

        // 2. Initialize the player
        const initPlayer = () => {
            if (!containerRef.current) return;

            // Clear container for the new iframe
            containerRef.current.innerHTML = `<div id="yt-player-${currentId}" class="w-full h-full"></div>`;

            playerRef.current = new window.YT.Player(`yt-player-${currentId}`, {
                videoId: currentId,
                playerVars: { rel: 0, modestbranding: 1 },
                events: {
                    onReady: () => {
                        setIsLoading(false);
                    },
                    onError: (event: any) => {
                        const errorCode = event.data;
                        console.warn(`YouTube Embed Error Code: ${errorCode} for video ${currentId}`);
                        setIsLoading(false);

                        // Error 100: Video deleted/private. Error 101/150: Embedding disabled by owner
                        if (errorCode === 100 || errorCode === 101 || errorCode === 150) {
                            // If our original video failed, swap to the backup!
                            if (currentId !== SAFE_BACKUP_VIDEO_ID) {
                                console.log("Swapping to backup video...");
                                setCurrentId(SAFE_BACKUP_VIDEO_ID);
                            } else {
                                // Even the backup failed (very rare), show manual link
                                setHasCriticalError(true);
                            }
                        }
                    }
                }
            });
        };

        // 3. Wait for API to be ready
        if (window.YT && window.YT.Player) {
            initPlayer();
        } else {
            window.onYouTubeIframeAPIReady = initPlayer;
        }

        return () => {
            if (playerRef.current) {
                playerRef.current.destroy();
            }
        };
    }, [currentId]);

    // If both the main video AND the backup video are blocked, show a graceful error state
    if (hasCriticalError) {
        return (
            <div className="aspect-video w-full rounded-xl overflow-hidden shadow-soft bg-muted flex flex-col items-center justify-center p-4 text-center border border-dashed border-gray-300">
                <AlertCircle className="w-8 h-8 text-muted-foreground mb-2" />
                <p className="text-sm font-medium text-foreground">This video restricts external embedding.</p>
                <a
                    href={`https://www.youtube.com/watch?v=${videoId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-3 inline-flex items-center gap-1.5 text-sm bg-primary text-primary-foreground px-4 py-2 rounded-md hover:bg-primary/90 transition-colors"
                >
                    Watch natively on YouTube <ExternalLink className="w-4 h-4" />
                </a>
            </div>
        );
    }

    return (
        <div className="relative aspect-video w-full rounded-xl overflow-hidden shadow-soft bg-black">
            {/* Loading State Spinner */}
            {isLoading && (
                <div className="absolute inset-0 flex items-center justify-center bg-muted z-10">
                    <Loader2 className="w-8 h-8 animate-spin text-primary" />
                </div>
            )}
            {/* Target container for the YouTube API */}
            <div ref={containerRef} className="w-full h-full" />
        </div>
    );
}