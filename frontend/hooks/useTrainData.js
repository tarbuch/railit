import { useState, useEffect, useCallback } from 'react';
import { fetchCompleteTrainData, predictETA, checkBackendHealth } from '../services/api.js';
import { getTodayDateString } from '../utils/formatters.js';

export function useTrainData(initialTrainNumber = '12919') {
  const [trainNumber, setTrainNumber] = useState(initialTrainNumber);
  const [journeyDate, setJourneyDate] = useState(getTodayDateString());
  const [targetStationCode, setTargetStationCode] = useState(null);
  
  const [trainData, setTrainData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [etaLoading, setEtaLoading] = useState(false);
  const [error, setError] = useState(null);
  const [lastRefreshed, setLastRefreshed] = useState(null);
  const [backendStatus, setBackendStatus] = useState({ isOnline: false, isConnected: false, isDemoMode: false, checked: false });

  // Check health on mount and keep polling periodically
  useEffect(() => {
    let mounted = true;
    const verifyHealth = async () => {
      const status = await checkBackendHealth();
      if (mounted) {
        setBackendStatus({
          isOnline: status.isOnline,
          isConnected: status.isConnected,
          isDemoMode: status.isDemoMode,
          checked: true,
          data: status.data
        });
      }
    };

    verifyHealth();
    const interval = setInterval(verifyHealth, 15000);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, []);

  // Main fetch function for entire train
  const loadTrain = useCallback(async (trainNum = trainNumber, date = journeyDate, targetCode = targetStationCode) => {
    if (!trainNum || !String(trainNum).trim()) {
      setError('Please enter a valid 5-digit train number.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const data = await fetchCompleteTrainData(trainNum, date, targetCode);
      setTrainData(data);
      if (data.isLive) {
        setBackendStatus(prev => ({ ...prev, isOnline: true, isConnected: true, isDemoMode: false, checked: true }));
      }
      if (data.target_station_code && !targetCode) {
        setTargetStationCode(data.target_station_code);
      }
      setLastRefreshed(new Date());
    } catch (err) {
      console.error('Failed to load train:', err);
      setError(err.message || 'Unable to fetch train information. Please check the train number and try again.');
    } finally {
      setLoading(false);
    }
  }, [trainNumber, journeyDate, targetStationCode]);

  // Recalculate ETA prediction when target station changes
  const updateTargetStation = useCallback(async (newTargetCode) => {
    setTargetStationCode(newTargetCode);
    if (!trainData) return;

    if (!newTargetCode) return;

    setEtaLoading(true);
    setError(null);
    try {
      const res = await predictETA({
        trainNumber: trainData.train_number,
        journeyDate: trainData.journey_date,
        targetStationCode: newTargetCode
      });
      if (!res?.data) {
        throw new Error('Backend returned no prediction data');
      }
      setTrainData(prev => ({
        ...prev,
        target_station_code: newTargetCode,
        prediction: res.data
      }));
    } catch (e) {
      console.error('Backend predictETA failed:', e);
      setError(`Unable to update ETA for station ${newTargetCode}: ${e.message}`);
    } finally {
      setEtaLoading(false);
    }
  }, [trainData]);

  // Handle incoming live telemetry update (e.g. from WebSocket)
  const handleLiveTelemetry = useCallback((liveUpdate) => {
    if (!trainData) return;
    
    setTrainData(prev => {
      if (!prev) return null;
      const updatedStatus = {
        ...prev.current_status,
        ...(liveUpdate.currentLocation || {}),
        speed_kmph: liveUpdate.speed ?? prev.current_status.speed_kmph,
        delay_minutes: liveUpdate.delayMinutes ?? prev.current_status.delay_minutes
      };
      
      return {
        ...prev,
        captured_at: new Date().toISOString(),
        current_status: updatedStatus
      };
    });
    setLastRefreshed(new Date());
    loadTrain(trainData.train_number, trainData.journey_date, trainData.target_station_code)
      .catch(err => console.warn('Telemetry refresh failed:', err.message));
  }, [trainData, loadTrain]);

  return {
    trainNumber,
    setTrainNumber,
    journeyDate,
    setJourneyDate,
    targetStationCode,
    updateTargetStation,
    trainData,
    loading,
    etaLoading,
    error,
    lastRefreshed,
    backendStatus,
    loadTrain,
    handleLiveTelemetry
  };
}
