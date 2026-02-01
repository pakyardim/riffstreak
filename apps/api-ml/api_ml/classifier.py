"""
Audio classifier using YAMNet from TensorFlow Hub.
"""

import numpy as np
import logging
from typing import Tuple
import os

logger = logging.getLogger(__name__)

# YAMNet class labels that correspond to guitar sounds
GUITAR_CLASSES = [
    'Acoustic guitar',
    'Electric guitar',
    'Guitar',
    'Bass guitar',
    'Plucked string instrument',
    'Musical instrument',
    'Music',
    'Strum'
]

# YAMNet class labels that correspond to speech
SPEECH_CLASSES = [
    'Speech',
    'Male speech, man speaking',
    'Female speech, woman speaking',
    'Child speech, kid speaking',
    'Conversation',
    'Narration, monologue',
    'Babbling',
    'Speech synthesizer',
    'Whispering'
]


class YAMNetClassifier:
    """
    YAMNet-based audio classifier for guitar vs speech detection.
    YAMNet is a pre-trained model from Google that classifies audio into 521 classes.
    """

    def __init__(self):
        """Initialize the YAMNet classifier."""
        self.model = None
        self.class_names = None
        self.guitar_indices = []
        self.speech_indices = []
        self._load_model()

    def _load_model(self):
        """Load YAMNet model from TensorFlow Hub."""
        try:
            import tensorflow as tf
            import tensorflow_hub as hub

            logger.info("Loading YAMNet model from TensorFlow Hub...")

            # Disable GPU if not available to avoid warnings
            os.environ['CUDA_VISIBLE_DEVICES'] = '-1'

            # Load the model
            model_url = 'https://tfhub.dev/google/yamnet/1'
            self.model = hub.load(model_url)

            # Load class names
            class_map_path = self.model.class_map_path().numpy().decode('utf-8')
            self.class_names = self._load_class_names(class_map_path)

            # Find indices for guitar and speech classes
            self._find_class_indices()

            logger.info(f"✅ YAMNet model loaded successfully!")
            logger.info(f"   Found {len(self.guitar_indices)} guitar-related classes")
            logger.info(f"   Found {len(self.speech_indices)} speech-related classes")

        except Exception as e:
            logger.error(f"Failed to load YAMNet model: {str(e)}")
            logger.warning("Falling back to simple heuristic classifier")
            self.model = None

    def _load_class_names(self, class_map_path: str) -> list:
        """Load YAMNet class names from CSV."""
        import csv

        class_names = []

        # Handle both URL and local file paths
        if class_map_path.startswith('http'):
            import urllib.request
            with urllib.request.urlopen(class_map_path) as f:
                reader = csv.DictReader([line.decode('utf-8') for line in f])
                for row in reader:
                    class_names.append(row['display_name'])
        else:
            # Local file path from TensorFlow Hub cache
            with open(class_map_path, 'r') as f:
                reader = csv.DictReader(f)
                for row in reader:
                    class_names.append(row['display_name'])

        return class_names

    def _find_class_indices(self):
        """Find indices of guitar and speech classes in YAMNet class names."""
        for i, class_name in enumerate(self.class_names):
            if any(guitar_class.lower() in class_name.lower() for guitar_class in GUITAR_CLASSES):
                self.guitar_indices.append(i)
            if any(speech_class.lower() in class_name.lower() for speech_class in SPEECH_CLASSES):
                self.speech_indices.append(i)

        logger.debug(f"Guitar class indices: {self.guitar_indices}")
        logger.debug(f"Speech class indices: {self.speech_indices}")

    def _fallback_classify(self, audio: np.ndarray, sample_rate: int) -> Tuple[bool, float]:
        """Fallback to simple heuristic if model fails to load."""
        # Calculate spectral centroid
        fft = np.fft.rfft(audio)
        freqs = np.fft.rfftfreq(len(audio), 1/sample_rate)
        magnitude = np.abs(fft)

        if np.sum(magnitude) > 0:
            spectral_centroid = np.sum(freqs * magnitude) / np.sum(magnitude)
        else:
            spectral_centroid = 0

        # Guitar typically has higher frequency content
        if spectral_centroid > 1200:
            is_guitar = True
            confidence = min(0.95, 0.5 + (spectral_centroid - 1200) / 3000)
        elif spectral_centroid < 600:
            is_guitar = False
            confidence = min(0.95, 0.5 + (600 - spectral_centroid) / 1000)
        else:
            is_guitar = spectral_centroid > 900
            confidence = 0.6

        logger.info(f"Fallback classification: centroid={spectral_centroid:.1f}Hz, is_guitar={is_guitar}")

        return is_guitar, round(confidence, 2)

    def classify(self, audio: np.ndarray, sample_rate: int) -> Tuple[bool, float]:
        """
        Classify audio as guitar or speech using YAMNet.

        Args:
            audio: Audio samples as numpy array
            sample_rate: Sample rate in Hz

        Returns:
            Tuple[bool, float]: (is_guitar, confidence)
        """
        if self.model is None:
            return self._fallback_classify(audio, sample_rate)

        try:
            import tensorflow as tf
            from .audio_utils import resample_audio

            # YAMNet expects 16kHz audio
            if sample_rate != 16000:
                audio = resample_audio(audio, sample_rate, 16000)

            # Convert to float32 and ensure correct shape
            audio = audio.astype(np.float32)

            # Run inference
            scores, embeddings, spectrogram = self.model(audio)
            scores = scores.numpy()

            # Average scores across time
            mean_scores = np.mean(scores, axis=0)

            # Calculate guitar score (max score among guitar classes)
            guitar_scores = [mean_scores[i] for i in self.guitar_indices]
            max_guitar_score = max(guitar_scores) if guitar_scores else 0.0

            # Calculate speech score (max score among speech classes)
            speech_scores = [mean_scores[i] for i in self.speech_indices]
            max_speech_score = max(speech_scores) if speech_scores else 0.0

            # Determine classification
            if max_guitar_score > max_speech_score:
                is_guitar = True
                confidence = float(max_guitar_score)
            else:
                is_guitar = False
                confidence = float(max_speech_score)

            # Get top class for debugging
            top_class_idx = np.argmax(mean_scores)
            top_class = self.class_names[top_class_idx]
            top_score = mean_scores[top_class_idx]

            logger.info(
                f"YAMNet classification: is_guitar={is_guitar}, confidence={confidence:.3f}, "
                f"guitar_score={max_guitar_score:.3f}, speech_score={max_speech_score:.3f}, "
                f"top_class='{top_class}' ({top_score:.3f})"
            )

            return is_guitar, round(confidence, 2)

        except Exception as e:
            logger.error(f"YAMNet inference failed: {str(e)}")
            return self._fallback_classify(audio, sample_rate)


# Singleton instance
_classifier_instance = None


def get_classifier():
    """
    Get or create the classifier instance (singleton pattern).

    Returns:
        YAMNetClassifier: The classifier instance
    """
    global _classifier_instance

    if _classifier_instance is None:
        _classifier_instance = YAMNetClassifier()

    return _classifier_instance
