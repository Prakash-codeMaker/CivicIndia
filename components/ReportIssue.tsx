import React, { useState } from 'react';
import { useRouter } from '../routing/RouterContext';
import { useUser } from '@clerk/clerk-react';
import { addReport } from '../lib/reportStore';
import { readExif, computeELA, averageHash, hammingDistance } from '../lib/imageVerification';
// AiIssueBot removed from report form UI per design decision

const issueTypes = [
  'Water Issues',
  'Sanitation',
  'Infrastructure',
  'Emergency',
  'Other'
];

interface FormErrors {
  issueType?: string;
  location?: string;
  description?: string;
  photo?: string;
}

const ReportIssue: React.FC = () => {
  const [issueType, setIssueType] = useState('');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [photoPreviews, setPhotoPreviews] = useState<string[]>([]);
  const [errors, setErrors] = useState<FormErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isProcessingAI, setIsProcessingAI] = useState(false);
  const [isSuggestingType, setIsSuggestingType] = useState(false);
  const [suggestedTags, setSuggestedTags] = useState<string[]>([]);
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [isFetchingLocation, setIsFetchingLocation] = useState(false);
  const [imageVerificationStatus, setImageVerificationStatus] = useState<'idle' | 'verifying' | 'verified' | 'rejected'>('idle');
  const [imageVerificationFeedback, setImageVerificationFeedback] = useState('');
  const [isConfirming, setIsConfirming] = useState(false); // State for confirmation dialog
  const { navigate } = useRouter();
  const { user } = useUser();
  // Load draft from sessionStorage if present (set by AiIssueBot draft helper)
  React.useEffect(() => {
    try {
      const raw = sessionStorage.getItem('report:draft');
      if (raw) {
        const draft = JSON.parse(raw);
        if (draft.issueType) setIssueType(draft.issueType);
        if (draft.location) setLocation(draft.location);
        if (draft.description) setDescription(draft.description);
        if (draft.photos && Array.isArray(draft.photos)) {
          // draft.photos are expected to be data URLs
          setPhotoPreviews(prev => [...prev, ...draft.photos]);
          // We cannot convert data URLs back to File easily here; store previews and let user reattach if needed
        }
        sessionStorage.removeItem('report:draft');
      }
    } catch (e) {
      // ignore
    }
  }, []);


    const processImagesWithAI = async (imageFiles: File[]) => {
    if (!imageFiles || imageFiles.length === 0) return;

    setIsProcessingAI(true);
    setImageVerificationStatus('verifying');
    setImageVerificationFeedback('Running local metadata, duplicate, and image-consistency checks only.');
    setSuggestedTags([]);

    try {
      const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
      for (const file of imageFiles) {
        if (!allowedTypes.has(file.type)) {
          setImageVerificationStatus('rejected');
          setImageVerificationFeedback('Upload a JPEG, PNG, or WebP image.');
          return;
        }
        if (file.size > 8 * 1024 * 1024) {
          setImageVerificationStatus('rejected');
          setImageVerificationFeedback('Each image must be 8 MB or smaller.');
          return;
        }
      }

      // These checks are advisory client-side heuristics, not proof of authenticity.
      const exifResults = await Promise.all(imageFiles.map(file => readExif(file)));
      const now = Date.now();
      for (const exif of exifResults) {
        const capturedAt = (exif as any)?.DateTimeOriginal || (exif as any)?.CreateDate;
        if (capturedAt) {
          const timestamp = new Date(capturedAt).getTime();
          if (Number.isFinite(timestamp) && Math.abs(now - timestamp) > 24 * 60 * 60 * 1000) {
            setImageVerificationStatus('rejected');
            setImageVerificationFeedback('Photo metadata is older than 24 hours. Please upload a recent photo.');
            return;
          }
        }
      }

      const hashes = await Promise.all(imageFiles.map(file => averageHash(file)));
      let existingHashes: string[] = [];
      try {
        const stored = JSON.parse(localStorage.getItem('image-hash-db') || '[]');
        if (Array.isArray(stored)) existingHashes = stored.filter((value): value is string => typeof value === 'string');
      } catch {
        existingHashes = [];
      }

      for (const hash of hashes) {
        if (existingHashes.some(existing => hammingDistance(hash, existing) <= 5)) {
          setImageVerificationStatus('rejected');
          setImageVerificationFeedback('This image resembles an image previously checked in this browser.');
          return;
        }
      }

      const elaResults = await Promise.all(imageFiles.map(file => computeELA(file)));
      for (const ela of elaResults) {
        if (ela && Number.isFinite(ela.avgDiff) && ela.avgDiff > 35) {
          setImageVerificationStatus('rejected');
          setImageVerificationFeedback('The image consistency heuristic flagged possible editing. A human reviewer should verify it.');
          return;
        }
      }

      try {
        localStorage.setItem('image-hash-db', JSON.stringify([...existingHashes, ...hashes].slice(-500)));
      } catch {
        // Local duplicate history is best-effort only.
      }

      setImageVerificationStatus('verified');
      setImageVerificationFeedback('Basic local checks passed. This does not prove the photo is genuine; reports may still be reviewed.');
    } catch (error) {
      console.warn('Local image screening unavailable:', error);
      setImageVerificationStatus('idle');
      setImageVerificationFeedback('Local screening could not complete. The report can still be reviewed by a person.');
    } finally {
      setIsProcessingAI(false);
    }
  };

const handlePhotoChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []) as File[];
    if (files.length > 0) {
      const newPhotos = [...photos, ...files];
      setPhotos(newPhotos);

      const newPreviews = files.map(file => URL.createObjectURL(file));
      setPhotoPreviews(prev => [...prev, ...newPreviews]);
      
      processImagesWithAI(files);
    }
  };

  const removePhoto = (indexToRemove: number) => {
    setPhotos(prev => prev.filter((_, index) => index !== indexToRemove));
    setPhotoPreviews(prev => {
        const newPreviews = prev.filter((_, index) => index !== indexToRemove);
        URL.revokeObjectURL(prev[indexToRemove]);
        return newPreviews;
    });
    if (photos.length === 1) { // Reset verification if all photos are removed
      setImageVerificationStatus('idle');
      setImageVerificationFeedback('');
      setSuggestedTags([]);
    }
  };

  const toggleTag = (tag: string) => {
    setSelectedTags(prev => {
        const newSet = new Set(prev);
        if (newSet.has(tag)) {
            newSet.delete(tag);
        } else {
            newSet.add(tag);
        }
        return newSet;
    });
  };
  
  const validate = (): FormErrors => {
      const newErrors: FormErrors = {};
      if (!issueType) newErrors.issueType = 'Please select an issue type.';
      if (!location.trim()) newErrors.location = 'Location is required.';
      if (!description.trim()) newErrors.description = 'Please provide a description.';
      if (photos.length === 0) newErrors.photo = 'At least one photo is required for verification.';
      return newErrors;
  };

  const handleGetLocation = () => {
    if (navigator.geolocation) {
        setIsFetchingLocation(true);
        navigator.geolocation.getCurrentPosition(
            (position) => {
                const { latitude, longitude } = position.coords;
                setLocation(`Approx. location near Lat: ${latitude.toFixed(4)}, Lon: ${longitude.toFixed(4)}`);
                setErrors(prev => ({...prev, location: undefined}));
                setIsFetchingLocation(false);
            },
            (error) => {
                console.error("Error getting location:", error);
                alert("Could not retrieve your location. Please enable location services or enter the address manually.");
                setIsFetchingLocation(false);
            }
        );
    } else {
        alert("Geolocation is not supported by this browser.");
    }
  };

    const suggestIssueType = async () => {
    const text = description.toLowerCase();
    if (!text.trim()) {
      setErrors(prev => ({ ...prev, issueType: 'Add a short description to get a local category suggestion.' }));
      return;
    }

    setIsSuggestingType(true);
    const keywordMap: Array<[string, string[]]> = [
      ['Water Issues', ['water', 'leak', 'drain', 'flood', 'pipe', 'sewage']],
      ['Sanitation', ['garbage', 'waste', 'trash', 'rubbish', 'dump', 'cleaning']],
      ['Infrastructure', ['pothole', 'road', 'bridge', 'streetlight', 'lamp', 'footpath', 'sidewalk']],
      ['Emergency', ['fire', 'accident', 'hazard', 'collapse', 'urgent', 'injury']],
    ];
    const match = keywordMap.find(([, keywords]) => keywords.some(keyword => text.includes(keyword)));
    if (match) {
      setIssueType(match[0]);
      setErrors(prev => ({ ...prev, issueType: undefined }));
    } else {
      setErrors(prev => ({ ...prev, issueType: 'No confident local suggestion. Please select a category manually.' }));
    }
    setIsSuggestingType(false);
  };

  const handleConfirmSubmit = () => {
    (async () => {
      setIsConfirming(false);
      setIsSubmitting(true);

      try {
        // Convert photos (File[]) to data URLs
        const filesToDataUrls = (files: File[]) => Promise.all(files.map(file => new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve((reader.result as string) || '');
          reader.onerror = (e) => reject(e);
          reader.readAsDataURL(file);
        })));

        const photosDataUrls = await filesToDataUrls(photos);

  // determine user id (if using Clerk)
  const userId = user?.id || 'guest';

        const item = await addReport({
          userId,
          issueType,
          location,
          description,
          photos: photosDataUrls,
          status: 'submitted',
        });

        // keep existing TrackPage compatibility which reads sessionStorage
        sessionStorage.setItem('newComplaintStatus', 'success');
        sessionStorage.setItem('newComplaintId', item.id);

        console.log('Report stored locally:', item);
      } catch (err) {
        console.error('Failed to store report:', err);
        sessionStorage.setItem('newComplaintStatus', 'failed');
      } finally {
        setIsSubmitting(false);
        navigate('/track'); // Navigate to track page
      }
    })();
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    
    if (imageVerificationStatus === 'rejected') {
        setErrors(prev => ({...prev, photo: 'Please upload a valid photo of the issue. The current one was rejected.'}));
        return;
    }

    const validationErrors = validate();

    if (validationErrors.issueType && Object.keys(validationErrors).length === 1 && (description.trim() || photos.length > 0)) {
        suggestIssueType();
        return; 
    }

    setErrors(validationErrors);

    if (Object.keys(validationErrors).length === 0) {
      setIsConfirming(true);
    }
  };

  const ConfirmationDialog = () => (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex justify-center items-center z-50">
      <div className="bg-primary-dark/80 border border-white/10 rounded-lg p-8 shadow-2xl w-full max-w-lg relative">
        <h2 className="text-2xl font-bold text-white mb-6">Confirm Your Report</h2>
        <div className="space-y-4 text-sm">
          <div className="flex justify-between border-b border-white/10 pb-2">
            <span className="font-semibold text-gray-400">Issue Type:</span>
            <span className="text-white">{issueType}</span>
          </div>
          <div className="flex justify-between border-b border-white/10 pb-2">
            <span className="font-semibold text-gray-400">Location:</span>
            <span className="text-white text-right">{location}</span>
          </div>
          <div>
            <span className="font-semibold text-gray-400">Description:</span>
            <p className="text-white mt-1 bg-dark-navy/50 p-2 rounded-md max-h-24 overflow-y-auto">{description}</p>
          </div>
          {photoPreviews.length > 0 && (
            <div>
              <span className="font-semibold text-gray-400">Photo:</span>
              <img src={photoPreviews[0]} alt="Report preview" className="mt-2 rounded-md max-h-32 w-auto" />
            </div>
          )}
        </div>
        <div className="mt-8 flex justify-end gap-4">
          <button
            type="button"
            onClick={() => setIsConfirming(false)}
            className="px-6 py-2 rounded-md text-sm font-semibold text-gray-300 bg-gray-700 hover:bg-gray-600 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirmSubmit}
            className="px-6 py-2 rounded-md text-sm font-semibold text-white bg-glow-blue hover:bg-blue-500 transition-colors"
          >
            Confirm & Submit
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {isConfirming && <ConfirmationDialog />}
      <div className="bg-primary-dark/50 rounded-lg border border-white/10 shadow-2xl p-8 backdrop-blur-sm">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-3">
            <form onSubmit={handleSubmit} noValidate>
              <div className="space-y-6">
            {/* Issue Type */}
            <div>
              <label htmlFor="issue-type" className="block text-sm font-medium text-gray-300">
                Issue Type
              </label>
              <select
                id="issue-type"
                name="issue-type"
                value={issueType}
                onChange={(e) => setIssueType(e.target.value)}
                className={`mt-1 block w-full pl-3 pr-10 py-2 text-base bg-dark-navy border-gray-600 focus:outline-none focus:ring-glow-blue focus:border-glow-blue sm:text-sm rounded-md text-white ${errors.issueType ? 'border-red-500' : ''}`}
              >
                <option value="" disabled>Select an issue</option>
                {issueTypes.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
              {errors.issueType && <p className="mt-2 text-sm text-red-500">{errors.issueType}</p>}
            </div>

            {/* Location */}
            <div>
               <label htmlFor="location" className="block text-sm font-medium text-gray-300">
                Location / Address
              </label>
              <div className="mt-1 flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-grow">
                      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                           <svg className="h-5 w-5 text-gray-400" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M5.05 4.05a7 7 0 119.9 9.9L10 18.9l-4.95-4.95a7 7 0 010-9.9zM10 11a2 2 0 100-4 2 2 0 000 4z" clipRule="evenodd" /></svg>
                      </div>
                      <input
                          type="text"
                          name="location"
                          id="location"
                          value={location}
                          onChange={(e) => setLocation(e.target.value)}
                          className={`block w-full pl-10 sm:text-sm bg-dark-navy border-gray-600 rounded-md focus:ring-glow-blue focus:border-glow-blue text-white ${errors.location ? 'border-red-500' : ''}`}
                          placeholder="e.g., Near City Park, Main Street"
                      />
                  </div>
                  <button
                      type="button"
                      onClick={handleGetLocation}
                      disabled={isFetchingLocation}
                      className="flex-shrink-0 w-full sm:w-auto inline-flex items-center justify-center px-4 py-2 border border-gray-600 text-sm font-medium rounded-md text-gray-300 bg-dark-navy hover:bg-primary-dark disabled:opacity-50"
                  >
                      {isFetchingLocation ? (
                          <svg className="animate-spin h-5 w-5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                      ) : (
                           <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                      )}
                      <span className="ml-2">Use My Location</span>
                  </button>
              </div>
              {errors.location && <p className="mt-2 text-sm text-red-500">{errors.location}</p>}
            </div>

            {/* Description */}
            <div>
              <label htmlFor="description" className="block text-sm font-medium text-gray-300">
                Description
              </label>
              <textarea
                id="description"
                name="description"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className={`mt-1 block w-full shadow-sm sm:text-sm bg-dark-navy border-gray-600 rounded-md focus:ring-glow-blue focus:border-glow-blue text-white ${errors.description ? 'border-red-500' : ''}`}
                placeholder="Describe the issue in detail..."
              ></textarea>
              {errors.description && <p className="mt-2 text-sm text-red-500">{errors.description}</p>}
            </div>

            {/* Photo Upload */}
            <div>
               <label className="block text-sm font-medium text-gray-300">
                Upload Photos
              </label>
                       <div className="mt-2 p-2 rounded-md text-xs bg-yellow-500/10 text-yellow-300 border border-yellow-500/20">
                         AI verification is disabled in the browser. Local checks are advisory only and do not establish image authenticity.
                       </div>
              {photoPreviews.length > 0 && (
                  <div className="mt-2 grid grid-cols-3 gap-4">
                      {photoPreviews.map((preview, index) => (
                          <div key={index} className="relative group">
                              <img src={preview} alt={`Preview ${index + 1}`} className="h-24 w-full object-cover rounded-md"/>
                               <button
                                  type="button"
                                  onClick={() => removePhoto(index)}
                                  className="absolute top-1 right-1 bg-red-600 text-white rounded-full p-1 text-xs opacity-0 group-hover:opacity-100 transition-opacity"
                                  aria-label="Remove photo"
                              >
                                 <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
                              </button>
                          </div>
                      ))}
                  </div>
              )}
              <div className={`mt-2 flex justify-center px-6 pt-5 pb-6 border-2 ${errors.photo ? 'border-red-500' : 'border-gray-600'} border-dashed rounded-md`}>
                <div className="space-y-1 text-center">
                   <svg className="mx-auto h-12 w-12 text-gray-500" stroke="currentColor" fill="none" viewBox="0 0 48 48" aria-hidden="true"><path d="M28 8H12a4 4 0 00-4 4v20m32-12v8m0 4v.01M28 8L36 16m0 0v12a4 4 0 01-4 4H16a4 4 0 01-4-4V12a4 4 0 014-4h12z" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  <div className="flex text-sm text-gray-400">
                    <label htmlFor="file-upload" className="relative cursor-pointer bg-dark-navy rounded-md font-medium text-glow-blue hover:text-blue-400 focus-within:outline-none focus-within:ring-2 focus-within:ring-offset-2 focus-within:ring-offset-dark-navy focus-within:ring-glow-blue">
                      <span className="p-1">Upload files</span>
                      <input id="file-upload" name="file-upload" type="file" className="sr-only" onChange={handlePhotoChange} accept="image/*" multiple/>
                    </label>
                    <p className="pl-1">or drag and drop</p>
                  </div>
                  <p className="text-xs text-gray-500">
                    JPEG, PNG, WebP up to 8MB
                  </p>
                </div>
              </div>
              {errors.photo && <p className="mt-2 text-sm text-red-600">{errors.photo}</p>}
              
              {/* AI Verification Status */}
              {imageVerificationStatus !== 'idle' && (
                  <div className={`mt-4 p-3 rounded-md text-sm flex items-start gap-3 ${
                      imageVerificationStatus === 'verifying' ? 'bg-blue-500/10 text-blue-300' :
                      imageVerificationStatus === 'verified' ? 'bg-green-500/10 text-green-300' :
                      imageVerificationStatus === 'rejected' ? 'bg-red-500/10 text-red-300' :
                      'bg-gray-500/10 text-gray-300'
                  }`}>
                      <div className="flex-shrink-0 mt-0.5">
                        {imageVerificationStatus === 'verifying' && (
                            <svg className="animate-spin h-5 w-5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                        )}
                        {imageVerificationStatus === 'verified' && (
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                        )}
                        {imageVerificationStatus === 'rejected' && (
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                        )}
                      </div>
                      <div>
                          <p className="font-semibold">
                              {imageVerificationStatus === 'verifying' ? 'Verifying Image...' :
                              imageVerificationStatus === 'verified' ? 'Basic Checks Passed' :
                              imageVerificationStatus === 'rejected' ? 'Verification Failed' :
                              'AI Verification'}
                          </p>
                          {imageVerificationFeedback && <p className="text-xs">{imageVerificationFeedback}</p>}
                      </div>
                  </div>
              )}
            </div>

             {/* AI Suggested Tags */}
            {(isProcessingAI || suggestedTags.length > 0) && (
              <div>
                <h3 className="text-sm font-medium text-gray-300">Suggested Tags</h3>
                {isProcessingAI && imageVerificationStatus !== 'verifying' && (
                    <div className="mt-2 text-sm text-gray-500 flex items-center">
                         <svg className="animate-spin -ml-1 mr-3 h-5 w-5 text-glow-blue" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                             <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                             <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                         </svg>
                         Analyzing for tags...
                    </div>
                )}
                 {!isProcessingAI && suggestedTags.length > 0 && (
                     <div className="mt-2 flex flex-wrap gap-2">
                         {suggestedTags.map(tag => (
                             <button
                                 key={tag}
                                 type="button"
                                 onClick={() => toggleTag(tag)}
                                 className={`px-3 py-1 text-sm rounded-full transition-colors ${
                                     selectedTags.has(tag) 
                                     ? 'bg-glow-blue text-white' 
                                     : 'bg-gray-700 text-gray-200 hover:bg-gray-600'
                                 }`}
                             >
                                # {tag}
                             </button>
                         ))}
                     </div>
                 )}
              </div>
            )}

              </div>
              <div className="mt-8">
                  <button
                      type="submit"
                      disabled={isSubmitting || isProcessingAI || isSuggestingType || imageVerificationStatus === 'rejected'}
                      className="w-full flex justify-center py-3 px-4 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-glow-blue hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-dark-navy focus:ring-glow-blue disabled:bg-gray-600 disabled:cursor-not-allowed"
                  >
                      {isSubmitting 
                          ? 'Submitting...' 
                          : isSuggestingType 
                          ? 'Suggesting Category...' 
                          : isProcessingAI
                          ? 'Processing Image...'
                          : 'Submit Report'}
                  </button>
              </div>
            </form>
          </div>

          {/* Right column AI assistant removed */}
        </div>
      </div>
    </>
  );
};

export default ReportIssue;