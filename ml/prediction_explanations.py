class ETAExplanationGenerator:
    """
    Generates human-readable explanations and factor breakdowns for ETA predictions.
    """

    @staticmethod
    def explain_prediction(prediction_item):
        current_delay = prediction_item.get("current_delay_minutes", 0) or 0
        total_delay = prediction_item.get(
            "predicted_delay_minutes",
            prediction_item.get("predicted_total_delay_minutes", current_delay),
        )
        total_delay = total_delay if total_delay is not None else current_delay
        delay_change = prediction_item.get(
            "predicted_delay_change_minutes",
            total_delay - current_delay,
        )
        speed = prediction_item.get("effective_speed_kmph", 45)
        dist_rem = prediction_item.get("distance_remaining_km", 0)
        station = (
            prediction_item.get("current_station")
            or prediction_item.get("station_code")
            or "current location"
        )
        prediction_source = prediction_item.get("prediction_source", "unknown")

        factors = []
        if current_delay > 30:
            factors.append({
                "factor": "Upstream Congestion",
                "impact": f"+{int(current_delay)} min accumulated delay",
                "score": min(1.0, current_delay / 120.0),
                "description": f"Train experienced significant delay ({int(current_delay)} mins) at earlier stations.",
            })
        elif current_delay > 0:
            factors.append({
                "factor": "Minor Schedule Variance",
                "impact": f"+{int(current_delay)} min delay",
                "score": current_delay / 60.0,
                "description": f"Train is running slightly behind schedule by {int(current_delay)} mins.",
            })
        else:
            factors.append({
                "factor": "On-Time Operation",
                "impact": "0 min delay",
                "score": 0.0,
                "description": "Train is currently operating on schedule.",
            })

        if speed < 30:
            factors.append({
                "factor": "Stationary / Slow Velocity",
                "impact": f"Speed {speed} km/h",
                "score": 0.8,
                "description": "Train is stationary or held at signal; fallback speed applied to prevent division by zero.",
            })
        else:
            factors.append({
                "factor": "Cruising Speed",
                "impact": f"Velocity {speed} km/h",
                "score": min(1.0, speed / 110.0),
                "description": f"Train maintaining healthy section speed of {speed} km/h.",
            })

        if delay_change > 0:
            change_text = f"delay may grow by {delay_change} mins"
        elif delay_change < 0:
            change_text = f"delay may recover by {abs(delay_change)} mins"
        else:
            change_text = "delay is expected to hold steady"

        summary = (
            f"At {station}, train has {int(current_delay)} mins recorded delay. "
            f"The model expects a total delay of {total_delay} mins at the target station; {change_text} "
            f"over the next {dist_rem} km ({prediction_source})."
        )

        return {
            "summary": summary,
            "recorded_delay_minutes": current_delay,
            "predicted_delay_minutes": total_delay,
            "predicted_delay_change_minutes": delay_change,
            "prediction_source": prediction_source,
            "effective_speed_kmph": speed,
            "factors": factors,
        }
