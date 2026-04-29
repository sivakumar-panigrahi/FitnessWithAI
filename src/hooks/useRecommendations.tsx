import { useState, useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { FitnessRecommendation } from '@/types/fitness';
import { toast } from 'sonner';
import { HealthData, ProgressRecord } from './useUserData';

const CACHE_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes

// 1. Change return type to include the data and a staleness flag
function loadCachedRecommendations(): { data: FitnessRecommendation | null; isStale: boolean } {
  try {
    const cached = localStorage.getItem('cachedRecommendations');
    if (cached) {
      const { recommendations, timestamp } = JSON.parse(cached);
      const isStale = !timestamp || Date.now() - timestamp >= CACHE_MAX_AGE_MS;
      // Return the data EVEN if it's stale so we bypass the loading screen
      return { data: recommendations, isStale };
    }
  } catch { }
  return { data: null, isStale: true };
}

// Add isBackground to parameters
interface GenerateParams {
  name: string;
  healthData: HealthData;
  progressHistory: ProgressRecord[];
  isBackground?: boolean;
}

export function useRecommendations() {
  // 2. Initialize state using the new cache structure
  const [cachedState] = useState(() => loadCachedRecommendations());
  const [recommendations, setRecommendations] = useState<FitnessRecommendation | null>(cachedState.data);
  const [isStale, setIsStale] = useState<boolean>(cachedState.isStale);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generateRecommendations = useCallback(async ({ name, healthData, progressHistory, isBackground = false }: GenerateParams) => {
    // 3. Skip the loading spinner if this is a background refresh
    if (!isBackground) {
      setLoading(true);
    }
    setError(null);

    try {
      const { data, error: fnError } = await supabase.functions.invoke('generate-recommendations', {
        body: {
          userData: {
            name,
            age: healthData.age,
            gender: healthData.gender,
            height: healthData.height,
            weight: healthData.weight,
            healthConditions: healthData.health_conditions,
            diseaseStages: healthData.disease_stages,
            dietPreference: healthData.diet_preference || 'non_vegetarian',
            progressHistory: progressHistory.map(p => ({
              weight: p.weight,
              bmi: p.bmi,
              recorded_at: p.recorded_at,
            })),
          },
        },
      });

      if (fnError) throw fnError;
      if (data?.error) throw new Error(data.error);

      if (data?.recommendations) {
        setRecommendations(data.recommendations);
        setIsStale(false); // Reset staleness flag on success

        localStorage.setItem('cachedRecommendations', JSON.stringify({
          recommendations: data.recommendations,
          timestamp: Date.now(),
          healthDataHash: JSON.stringify(healthData),
        }));
      }
    } catch (err) {
      console.error('Failed to generate recommendations:', err);
      setError(err instanceof Error ? err.message : 'Failed to generate recommendations');

      const cached = localStorage.getItem('cachedRecommendations');
      if (cached) {
        const { recommendations: cachedRecs } = JSON.parse(cached);
        setRecommendations(cachedRecs);
        // Only show warning if we weren't doing a silent background refresh
        if (!isBackground) {
          toast.warning('Using cached recommendations. AI service temporarily unavailable.');
        }
      } else if (!isBackground) {
        toast.error('Failed to generate recommendations. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  return {
    recommendations,
    loading,
    error,
    isStale, // 4. Export the stale flag
    generateRecommendations,
  };
}