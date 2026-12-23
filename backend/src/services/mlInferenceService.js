import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import logger from '../utils/logger.js';
import { getModelMetadata } from './mlFeatureBuilder.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PYTHON_SCRIPT_PATH = path.resolve(__dirname, '../../../ml/inference/predict_single.py');
const ML_MAX_DELAY_MINUTES = getModelMetadata().prediction_max_delay_minutes ?? 180;

function normalizePredictionValue(data) {
  const candidate = data?.predicted_delay_minutes ?? data?.predicted_total_delay_minutes;
  const value = Number(candidate);
  return Number.isFinite(value) ? value : null;
}

function buildSuccessResult(data, source, fallbackModel) {
  const predictedDelayMinutes = normalizePredictionValue(data);
  if (predictedDelayMinutes === null) return null;
  if (predictedDelayMinutes < 0 || predictedDelayMinutes > ML_MAX_DELAY_MINUTES) {
    logger.warn(`ML prediction ${predictedDelayMinutes} outside sane range 0-${ML_MAX_DELAY_MINUTES}; ignoring.`);
    return null;
  }

  return {
    success: true,
    predictedDelayMinutes,
    model: data.model || fallbackModel,
    source,
    domain_warnings: data.domain_warnings || []
  };
}

export async function runMLInference(features) {
  const mlEnabled = process.env.ML_ENABLED !== 'false';
  const mlUrl = process.env.ML_INFERENCE_URL || 'http://127.0.0.1:8000/api/predict-single';
  const mlTimeoutMs = Number(process.env.ML_INFERENCE_TIMEOUT_MS) || 10000;
  const httpTimeoutMs = Math.min(mlTimeoutMs, 2000);

  if (!mlEnabled) {
    return { success: false, source: 'ml_disabled' };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), httpTimeoutMs);
    let data = null;
    try {
      const httpRes = await fetch(mlUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(features),
        signal: controller.signal
      });
      if (httpRes.ok) {
        data = await httpRes.json();
      }
    } finally {
      clearTimeout(timer);
    }

    if (data?.status === 'success') {
      const result = buildSuccessResult(data, 'ml_http_service', 'RandomForestRegressor (HTTP)');
      if (result) return result;
    }
  } catch (error) {
    logger.debug(`ML HTTP inference unavailable: ${error.message}`);
  }

  if (fs.existsSync(PYTHON_SCRIPT_PATH)) {
    try {
      const result = await new Promise((resolve, reject) => {
        const pythonCmd = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
        const pyProc = spawn(pythonCmd, [PYTHON_SCRIPT_PATH], {
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: mlTimeoutMs
        });

        let outputData = '';
        let errorData = '';

        pyProc.stdout.on('data', (chunk) => {
          outputData += chunk.toString();
        });
        pyProc.stderr.on('data', (chunk) => {
          errorData += chunk.toString();
        });
        pyProc.on('error', reject);
        pyProc.on('close', (code) => {
          if (code !== 0 || !outputData.trim()) {
            reject(new Error(errorData || `Python process exited with code ${code}`));
            return;
          }
          try {
            const parsed = JSON.parse(outputData.trim());
            if (parsed.status === 'success') {
              resolve(parsed);
            } else {
              reject(new Error(parsed.error || 'Python ML inference failed'));
            }
          } catch (jsonError) {
            reject(jsonError);
          }
        });

        pyProc.stdin.write(JSON.stringify(features));
        pyProc.stdin.end();
      });

      const normalized = buildSuccessResult(result, 'ml_python_bridge', 'RandomForestRegressor (Local)');
      if (normalized) return normalized;
    } catch (procError) {
      logger.debug(`ML child process inference skipped: ${procError.message}`);
    }
  }

  return {
    success: false,
    source: 'kinematic_physics_fallback'
  };
}
