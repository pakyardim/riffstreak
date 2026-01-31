"""
Mock audio classifier for testing (Story 2).
Will be replaced with real ML model in Story 4.
"""

import numpy as np
import logging
from typing import Tuple

logger = logging.getLogger(__name__)


class MockAudioClassifier:
    """
    Mock classifier that returns deterministic results based on audio characteristics.
    This will be replaced with a real ML model (YAMNet or CNN) in Story 4.
    """

    def __init__(self):
        logger.info("Initialized MockAudioClassifier (will be replaced in Story 4)")

    def classify(self, audio: np.ndarray, sample_rate: int) -> Tuple[bool, float]:
        """
        Mock classification based on simple heuristics.

        For testing purposes, this uses simple rules:
        - Higher frequency content -> more likely guitar
        - Lower frequency content -> more likely speech

        Args:
            audio: Audio samples as numpy array
            sample_rate: Sample rate in Hz

        Returns:
            Tuple[bool, float]: (is_guitar, confidence)
        """
        # Simple heuristic: calculate spectral centroid
        # Guitar typically has higher frequency content than speech

        # Calculate simple frequency characteristics
        fft = np.fft.rfft(audio)
        freqs = np.fft.rfftfreq(len(audio), 1/sample_rate)
        magnitude = np.abs(fft)

        # Calculate spectral centroid (weighted mean frequency)
        if np.sum(magnitude) > 0:
            spectral_centroid = np.sum(freqs * magnitude) / np.sum(magnitude)
        else:
            spectral_centroid = 0

        # Simple classification logic:
        # Guitar sounds typically have spectral centroid > 1000 Hz
        # Speech typically has spectral centroid < 800 Hz

        if spectral_centroid > 1200:
            is_guitar = True
            confidence = min(0.95, 0.5 + (spectral_centroid - 1200) / 3000)
        elif spectral_centroid < 600:
            is_guitar = False
            confidence = min(0.95, 0.5 + (600 - spectral_centroid) / 1000)
        else:
            # Uncertain range
            is_guitar = spectral_centroid > 900
            confidence = 0.6

        logger.info(
            f"Mock classification: spectral_centroid={spectral_centroid:.1f}Hz, "
            f"is_guitar={is_guitar}, confidence={confidence:.2f}"
        )

        return is_guitar, round(confidence, 2)


# Singleton instance
_classifier_instance = None


def get_classifier() -> MockAudioClassifier:
    """
    Get or create the classifier instance (singleton pattern).

    Returns:
        MockAudioClassifier: The classifier instance
    """
    global _classifier_instance

    if _classifier_instance is None:
        _classifier_instance = MockAudioClassifier()

    return _classifier_instance
