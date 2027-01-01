export type SubcategoryEntry = string | { label: string; subSubcategories: string[] };
export type CategoriesDict = Record<string, SubcategoryEntry[]>;

export interface DirectoryCategoryDoc {
    id?: string;
    group?: string;
    parentCategory?: string;
    category?: string;
    categoryName?: string;
    subcategory?: string;
    subSubcategory?: string;
    status?: string;
    imageUrl?: string;
    metaDescription?: string;
    metaKeywords?: string;
    description?: string;
    [key: string]: any;
}

export const getSubLabel = (entry: SubcategoryEntry): string =>
    typeof entry === "string" ? entry : entry.label;

export const hasSubSub = (entry: SubcategoryEntry): entry is { label: string; subSubcategories: string[] } =>
    typeof entry !== "string";

// Snapshot of the live directory categories. Only category changes made after this time are applied on top of it.
const CATEGORY_SNAPSHOT_AT = 1798063199851;

export const DEFAULT_BUSINESS_CATEGORIES: CategoriesDict = {
    "Artificial Intelligence": [
        "Clinical & Clinical Opeartions",
        "Data & Analytics Services",
        "Development & Modeling",
        "Drug Discovery & R&D",
        "Implementation & Integration",
        "Manufacturing & Quality (CMC)",
        "Medical & Commercial",
        "Regulatory & Submission Support",
    ],
    "Asset Acquisition & Disposition": [
        "Asset Valuation",
        "Equipment Brokerage",
        "Facility Leasing",
        "Facility Sales",
        "GMP Space",
        "Lab Space",
        "Laboratory Equipment",
        "Manufacturing Equipment",
        "Non-GMP Space",
        "Used Equipment",
        "Used Equipment Sales",
    ],
    "Automation": [
        "Equipment",
        "Facility",
        "Laboratory Systems",
        "Manufacturing",
        "Packaging",
        "Process Analytical Technologies",
        "Warehouse",
    ],
    "Available Facilities & Spaces": [
        "Cleanrooms & Controlled Environments",
        "Drug Product Manufacturing Facilities",
        "Drug Substance Manufacturing Facilities",
        "Fill-Finish Facilities",
        "Laboratory Facilities",
        "Manufacturing Suites",
        "Packaging Facilities",
        "Research & Development Facilities",
        "Warehousing & Storage Facilities",
    ],
    "Biological Banks & Repositories": [
        "Cell Banking",
        "Characterization",
        "Creation",
        "Cryopreservation",
        "DNA Sizing & Barcoding",
        "Genetic Material Banking",
        "Genetic Stability",
        "Microbial Banking",
        "Qualification",
        "Release testing",
        "Storage",
        "Virus Banking",
    ],
    "Building Systems & Controls": [],
    "Business Development & Partnering": [
        "Business Development",
        "Corporate Strategy",
        "Investment & Financing",
        "Licensing & Partnerships",
        "Mergers & Acquisitions",
        "Partnering & Networking",
        "Startups & Emerging Biotech",
        "Venture Capital",
    ],
    "Clinical & Diagnostic Testing": [
        "Blood",
        "Compartmental Specimens",
        "Donor",
        "Genetics",
        "HLA Typing",
        "Molecular Specimens",
        "Plasma",
        "Serum",
        "Tissues",
    ],
    "Clinical Research & Related Activities": [
        {"label":"Biobanking & Specimen Services","subSubcategories":["Biobanking & Storage","Biospecimen Collection & Processing","Biospecimen Management","Central Laboratory Services","Sample Logistics","Sample Management","Specialty Laboratory Services"]},
        {"label":"Clinical Data & Statistics","subSubcategories":["Biostatistics","Clinical Data Management","Electronic Data Capture (EDC) Support","Statistical Analysis"]},
        {"label":"Clinical Operations","subSubcategories":["Clinical Monitoring","Clinical Trial Management","Decentralized & Hybrid Trials","Investigator & Site Support","Medical Monitoring","Site Initiation & Closeout","Site Management","Site Selection & Qualification","Vendor Management"]},
        {"label":"Clinical Trial Contracts & Administration","subSubcategories":["Clinical Trial Agreements","Contract Support","Investigator Payments","Site Budget & Payment Support","Site Contracting","Trial Documentation Support"]},
        {"label":"Clinical Trial Supply & Logistics","subSubcategories":["Cold Chain Logistics","Depot & Distribution Services","Randomization & Kit Management","Returns & Reconciliation","Supply Management"]},
        {"label":"Local & In-Country Trial Support","subSubcategories":["Country-Specific Trial Support","Language & Translation Support","Local Contact / In-Country Support","Site & Investigator Support","Vendor Coordination"]},
        {"label":"Patient Services","subSubcategories":["Patient Concierge Services","Patient Engagement & Support","Patient Recruitment & Retention","Patient Travel & Logistics"]},
        {"label":"Research & Development","subSubcategories":["Assay Development","Biomarker Discovery & Development","Discovery Research","Disease Modeling","Drug Discovery","Hit Identification & Screening","Lead Optimization","Mechanism of Action Studies","Preclinical Research","Research Models & Platforms","Target Identification & Validation","Translational Sciences"]},
        {"label":"Study Design & Planning","subSubcategories":["Country & Site Feasibility","Feasibility Studies","Project Management","Protocol Development & Writing","Study Design","Trial Planning & Management"]},
    ],
    "CMC Development Services": [
        "Formulation Development",
        "Process Characterization",
        "Process Development",
        "Process Scale-Up",
        "Technology Transfer",
    ],
    "Digital Solutions for Life Sciences": [
        "CRM Systems",
        "Data Integration",
        "Document Management Solutions",
        "ERP Systems",
        "LIMS",
        "Process Automation",
        "QMS & Change Control Systems",
        "Reporting & Analytics",
        "System Implementation",
        "System Validation",
    ],
    "Engineering Services": [
        "Computer Systems",
        "Environmental Controls",
        "Equipment",
        "Facility",
        "Process",
        "Utilities",
        "Warehouse",
    ],
    "Environmental Monitoring & Testing": [
        "Air Quality Testing",
        "Cleanroom Certification & Qualification",
        "Cleanroom Monitoring",
        "Contamination Control",
        "Environmental Monitoring",
        "Microbial Monitoring & Testing",
        "Smoke Studies",
        "Temperature & Humidity Mapping",
    ],
    "Equipment Suppliers": [
        "Auxiliary Equipment",
        "Building Systems",
        "Cleaning",
        "Drug Product Manufacturing & Filling",
        "Drug Substance Manufacturing",
        "Laboratory",
        "Packaging",
        "Storage",
        "Utilities",
        "Warehouse",
        "Water Purification",
    ],
    "Equipment Support Services": [
        "Calibration Services",
        "Equipment Relocation",
        "Maintenance Services",
        "Preventive Maintenance",
        "Repair Services",
        "Spare Parts & Components",
    ],
    "Extractables & Leachables": [
        "Container Closure & Packaging Systems",
        "E&L Risk Assessments",
        "E&L Strategy & Regulatory Guidance",
        "E&L Study Design & Data Interpretation",
        "Single-Use Systems & Manufacturing Components",
        "Toxicological Risk Assessments",
    ],
    "Genomics Services": [
        "Bioinformatics Analysis",
        "DNA Sequencing",
        "Gene Expression Analysis",
        "Genotyping",
        "NGS Services",
        "RNA Sequencing",
        "Single Cell Genomics",
        "Variant Analysis",
    ],
    "Gowning & Protective Equipment": [
        "Cleanroom Garments",
        "Disposable Apparel",
        "Gloves",
        "Masks & Respirators",
        "Protective Equipment",
        "Shoe & Sleeve Covers",
        "Sterile Gowning",
    ],
    "Import & Export Services": [
        "Customs & Trade Compliance",
        "Export Services",
        "Import Services",
        "In-Country Agent",
        "Logistics Coordination",
        "Product Registration Support",
    ],
    "Intellectual Property Services": [
        "Freedom to Operate (FTO)",
        "IP Due Diligence",
        "IP Valuation",
        "Licensing & Technology Transfer",
        "Patent Drafting & Prosecution",
        "Patent Search & Analysis",
        "Patent Strategy",
        {"label":"Region(s)","subSubcategories":["Africa","Asia-Pacific","Europe","Latin America","Middle East","North America"]},
        "Trademark Services",
    ],
    "Labeling Services": [
        "Artwork Management",
        "Label Design",
        "Label Printing",
        "Multilingual Labeling",
        "Serialization & Barcoding",
    ],
    "Laboratory & Analytical Services": [
        {"label":"Assay & Method Development","subSubcategories":["Analytical Method Development","Cleaning Method Development","Custom Assay Development","HCP Assay Development","Immunogenicity Assay Development","Method Qualification & Validation","Method Transfer","Novel Modality Assay Development","Potency Assay Development"]},
        {"label":"Container & Packaging Testing","subSubcategories":["Container & Component Compatibility Studies","Container Closure Integrity Testing (CCIT)","Container Closure System Qualification","Drug-Device Compatibility Testing","Extractables & Leachables (E&L) Studies","In-Use Compatibility Studies","Packaging Material Testing","Packaging Performance & Integrity Testing"]},
        {"label":"Genomics & Omics Services","subSubcategories":["Epigenomics & DNA","Genomic Data Analysis & Bioinformatics","Genomics for Infectious Diseases","Genotyping & Phenotyping","Immune Repertoire Sequencing","Metabolomics & Lipidomics","Metagenomics & Microbiome Analysis","Methylation Analysis","Multi-Omics Integration & Analysis","Next-Generation Sequencing (NGS)","Proteomics & Protein Profiling","RNA & DNA Extraction","Single-Cell Sequencing & Analysis","Spatial Transcriptomics","Transcriptomics & RNA Sequencing","Whole Genome & Exome Sequencing"]},
        {"label":"Material Qualification","subSubcategories":["Cell Banks","Compendial Material","Excipients/Novel Excipients","GMP Materials","Lipids","Non-GMP Materials","Polymers","Raw Materials","Single-Use Component Qualification","Solvents","Virus Banks"]},
        {"label":"Microbiology & Sterility","subSubcategories":["Adventitious Agent Testing","Media Fill Studies","Microorganism Identification","Mycoplasma Testing","Sterility Testing"]},
        {"label":"Pathology & Tissue Analysis","subSubcategories":["Histology","Pathology Services","Tissue Analysis"]},
        {"label":"Product & Release Testing","subSubcategories":["Chemical & Physical Testing","Compendial Testing","Genetic Stability","QC Testing","Release Testing"]},
        {"label":"Product Type / Modality","subSubcategories":["Biologics","Cell & Gene Therapy","Cell Therapies","Creams & Ointments","Diagnostics","Dispersions","Liquids","Non-Sterile Products","Nucleic Acid Therapies","Ophthalmic Products","Personalized Medicines","Potent & Toxic Materials","RNA-Based Therapies","Small Molecules","Solutions","Sterile Products","Traditional Vaccines","Viral Vector Products"]},
        {"label":"Reference Standards & Characterization","subSubcategories":["Characterization Assays","Reference Standard Establishment & Qualification"]},
        {"label":"Sample Management","subSubcategories":["Apheresis & Cell Collections","Global Sample Logistics","Pre-Analytical & PBMC Processing"]},
        {"label":"Specialized Testing","subSubcategories":["Adventitious Agents","Bioassays & Potency Assays","Endotoxin","Enzymatic Assays","Flow Cytometry","Immunoassays","Sterility"]},
    ],
    "Laboratory Reagents & Materials": [
        "Analytical Reagents",
        "Antibodies",
        "Assay Kits & Reagents",
        "Cell Culture Reagents",
        "Chromatography Reagents & Materials",
        "Laboratory Chemicals",
        "Laboratory Consumables",
        "Microbiology Media",
        "Molecular Biology Reagents",
        "Primers & Probes",
        "Protein & Peptide Reagents",
        "Reference Standards & Certified Reference Materials",
        "Stains & Dyes",
        "Transfection & Gene Editing Reagents",
    ],
    "Manufacturers": [
        {"label":"Drug Product","subSubcategories":["Capsules","Combination Products","Controlled Release","Emulsions","Inhalation Products","Injectables","Liquids","Lyophilized","Nano Technology","Nasal Products","Novel Modalities","Nucleic acid","Ophthalmic Products","Patient Specific","Personalized Medicines","Powders","Radiopharmaceuticals","RNA","Solid Dispersions","Solid Oral Dosage","Specialty Services","Sprays","Sterile Products","Suppositories","Topicals","Viruses","Visual Inspection"]},
        {"label":"Drug Substance","subSubcategories":["Advanced Therapies","Antibody Conjugates","Biologics & Large Molecules","Biosimilars","Bispecifics","Cell Therapies","Chemical Entities & Active Pharmaceutical Ingredients","Gene Editing Based Therapies","Gene Therapies","iPSC-based therapies","Novel Modalities","Nucleic Acid Based Therapies","Oligonucleotide Therapeutics","Oncolytic Virus Based Therapies","Patient Specific","Peptide Therapeutics","Personalized Medicines","Plasmid DNA","Radiopharmaceuticals","RNA Based Therapies","Vaccines","Viral Vector Therapies"]},
        {"label":"Drug-Device Combination Products","subSubcategories":["Autoinjectors","Prefilled Syringes","Transdermal Combination Products","Wearable Injectors"]},
        {"label":"Packaging","subSubcategories":["Blister Packaging","Customized Services","Medical Device Packaging","Primary Packaging & Labeling","Repackaging & Labeling","Secondary Packaging & Labeling","Serialization","Sleeve Packaging","Track & Trace Services","Visual Inspection"]},
        {"label":"Vaccine Manufacturing","subSubcategories":["Anti Sera","Combination","Conjugate","Inactivated","Live-Attenuated","Non-Replicating Viral Vector","Nucleic Acid Vaccines","Recombinant","Replicating Viral Vector","Subunit Vaccines","Toxoid","Whole Pathogen"]},
    ],
    "Material Sciences": [
        "Adhesives & Sealants",
        "Biomaterials",
        "Coatings & Surface Technologies",
        "Glass & Containers",
        "Material Characterization & Testing",
        "Metals & Alloys",
        "Polymers & Elastomers",
        "Specialty Materials",
    ],
    "Materials, Excipients & Bioprocess Supplies": [
        {"label":"Biological Materials","subSubcategories":["Cell Lines & Strains","Expression Systems","Genes & Nucleic Acids","Immune Cells","Primary Human Cells","Proteins & Enzymes","Stem Cells","Tissue & Cultures"]},
        {"label":"Excipients","subSubcategories":["Compendial Excipients","Functional Excipients","GMP / Custom Excipients","Lipids","Non-Compendial Excipients","Novel Excipients","Solubilization & Delivery Excipients"]},
        {"label":"Process Materials & Reagents","subSubcategories":["Buffers","Cell Culture Media","Chemicals","Cytokines & Growth Factors","Enzymes","Gases","Process Reagents","Process Solutions","Solvents"]},
        {"label":"Single-Use & Process Consumable","subSubcategories":["Bags & Bioprocess Containers","Connectors & Fittings","Custom Single-Use Systems","Filters & Filtration Components","Fluid Transfer Components","Manifolds & Assemblies","Other Single-Use Components","Sampling Systems","Single-Use Sensors","Tubing"]},
    ],
    "Medical Devices & Delivery Systems": [
        {"label":"Clinical & Post‑Market","subSubcategories":["Adverse Event Management","Biostatistics","Clinical Trials (Devices)","Contract Support","Data Management","Patient Recruitment & Support","Pharmacovigilance","Post‑Market Surveillance (PMS)","Product Complaints Management","Project Management","Site Selection & Qualification","SOP Drafting & Review","Study Design","Trial Planning & Management","Vendor Management"]},
        {"label":"Design & Development","subSubcategories":["Device Design","Device Testing","Engineering","Human Factors / Usability","Model Selection (algorithms)","Prototype Development"]},
        {"label":"Device Types","subSubcategories":["Ablation Therapy Devices","Companion Diagnostics","Delivery Systems (drug‑device combinations","Diagnostics","Imaging Devices","Implantable Devices","In Vitro Diagnostics (IVD)","Inhalers","Injectors","Medical Equipment","Pumps","Single‑Use Devices","Surgical Devices"]},
        {"label":"Manufacturing & Supply Chain","subSubcategories":["Assembly","Component Manufacturing","Contract Manufacturing","Device Packaging & Labeling","Device Sterilization","Distribution","Prototype Manufacturing","Supply Chain Management","Validation / Qualification"]},
        {"label":"R&D & Specialized Testing","subSubcategories":["Biocompatibility Testing","Device Performance & Functional Testing","Drug-Device Compatibility Testing","Extractables & Leachables Testing","Human Factors & Usability Testing","Laboratory & Analytical Testing","Material Characterization & Testing","Mechanical & Physical Testing","Research Platforms & Technologies","Specialized Testing Services"]},
        {"label":"Regulatory & Complinace","subSubcategories":["CE Marking (EU MDR/IVDR) or International Equivalents","Clinical Evaluation Reports (CER)","Device Testing & Certification","ISO Certifications","Packaging Validation (ISO)","QMS for Devices (ISO)","Risk Management (ISO)","SaMD Compliance","Sterilization Validation (ISO)","Technical File / Design Dossier","Usability Engineering"]},
        {"label":"Therapeutic Areas","subSubcategories":["Cardiology","CNS / Neurology","Critical Care","Dermatology","Infectious Disease","Men’s Health","Nephrology","Oncology","Ophthalmology","Pediatrics","Respiratory","Rheumatology","Urology","Women’s Health"]},
    ],
    "Modeling & Informatics": [
        "AI & Machine Learning Analytics",
        "Bioinformatics & Multi-Omics Analysis",
        "Cheminformatics & Computational Chemistry",
        "Clinical Trial Modeling & Simulation",
        "Computational Biology & Molecular Modeling",
        "In Silico Assessments & Predictive Toxicology",
        "PBPK & PK/PD Modeling",
        "Pharmacometrics & Population Modeling",
        "Quantitative Systems Pharmacology (QSP)",
    ],
    "Non-Clinical Research Services": [
        "Animal Models",
        "Bioanalysis",
        "Biomarker Services",
        "DMPK / ADME",
        "Histology & Pathology",
        "In Vitro Studies",
        "In Vivo Studies",
        "Pharmacology Studies",
        "Safety Pharmacology",
        "Toxicology Assessments",
        "Toxicology Studies",
        "Translational Research",
    ],
    "Packaging & Delivery Systems": [
        {"label":"Closures & Container Components","subSubcategories":["Caps & Closures","Closed System Devices (CSTDs)","Custom Solutions","Labels & Seals","Plunger Rods","Seals"]},
        {"label":"Cold Chain & Protective Packaging","subSubcategories":["Child-Resistant Packaging","Cold Chain Packaging","Desiccants & Absorbers","Sterile Packaging","Tamper-Evident Packaging","Temperature-Controlled Containers"]},
        {"label":"Connected & Smart Packaging","subSubcategories":["Smart Labels","Track & Trace / Serialization"]},
        {"label":"Drug Delivery & Administration Systems","subSubcategories":["Catheters","IV & Blood Filters","IV Equipment","Nebulizers","Needles","Ophthalmic Consumables","Pulmonary Delivery Devices","Solid Dose Injectors","Wearable Injectors"]},
        {"label":"Flexible Packaging","subSubcategories":["Blisters","Pouches & Bags"]},
        {"label":"Primary Packaging","subSubcategories":["Aerosols","Airless Systems","Ampoules","Bags","Bottles & Jars","Dropper Bottles & Droppers","Measuring Devices","Plastic Containers","Pre-Fillable Systems","Scoops","Specialty Containers","Syringes","Tubes","Vials"]},
        {"label":"Secondary Packaging","subSubcategories":["Cartons & Boxes","Kits","Packaging Sleeves","Secondary Packaging Materials"]},
    ],
    "Pest Management Services (GMP Facility)": [],
    "Pharmacovigilance & Drug Safety": [
        "Adverse Event & Case Management",
        "Aggregate Safety Reporting",
        "End-to-End Pharmacovigilance Services",
        "EU QPPV or Equivalet",
        "Literature Surveillance",
        "Local Safety / PV Support",
        "Post-Authorization & Post-Marketing Safety",
        "Risk & Signal Management",
        "Safety Database Management",
    ],
    "Project Management": [
        "Clinical Projects",
        "CMC Projects",
        "Equipment & Capital Projects",
        "Facility Projects",
        "IT Projects",
        "Nonclinical Projects",
        "Regulatory Submissions",
        "Technology Transfer Projects",
    ],
    "QP Services": [
        "Audit & Supplier Oversight",
        "Batch Review",
        "GDP Qualified Person Services",
        "Import Services",
        "QP Release & Certification",
        "Quality Oversight",
    ],
    "Radiopharmaceuticals": [
        {"label":"Facilities & Infrastructure","subSubcategories":["Cyclotron & Radioisotope Production Facilities","Hot Cells","Isolators & Containment Systems","Radiochemistry Laboratories","Radiopharmaceutical Cleanrooms","Shielded Manufacturing Facilities"]},
        {"label":"Manufacturing & Packaging","subSubcategories":["Aseptic Processing","Clinical Supply Manufacturing","Commercial Manufacturing","Packaging & Labeling","Radioisotope Production","Radiolabeling & Radiochemical Synthesis","Radiopharmaceutical Formulation & Filling"]},
        {"label":"Research & Development","subSubcategories":["Clinical Development","Dosimetry & Biodistribution Studies","Preclinical Research","Radiochemistry Development","Radiolabeling Method Development","Radiopharmaceutical Analytical Method Development","Radiopharmaceutical Formulation Development","Targeting Ligand & Conjugate Development"]},
        {"label":"Testing & Release","subSubcategories":["Analytical Method Validation","Batch Release & Certification","Container Closure Integrity Testing","Purity & Identity Testing","QC Testing","Radio Nuclidic Purity & Identity Testing","Radioactivity & Specific Activity Testing","Radiochemical","Radiochemical Stability Testing","Residual Solvent & Impurity Testing","Sterility & Endotoxin Testing"]},
    ],
    "Regulatory Services": [
        "Clinical Writing & Review",
        "CMC Writing & Review",
        "Environmental Risk Assessments",
        "GMO Applications & Assessments",
        "GMO Compliance",
        "Medical Writing",
        "Non-Clinical Writing  & Review",
        "Operations & Publishing",
        "Project Management",
        {"label":"Region(s)","subSubcategories":["Africa","Asia-Pacific","Europe","Latin America","Middle East","North America"]},
        "Regulatory Intelligence",
    ],
    "Security & Access Management": [
        "Badge/Card Access System Providers",
        "Biometric Access",
        "Controlled Substance Security Specialists",
        "Security consultants",
        "Security system integrators",
        "Visitor Management Providers",
    ],
    "Stability & Storage Services": [
        {"label":"Stability Testing","subSubcategories":["Accelerated Stability","Forced Degradation","Freeze-Thaw Studies","In-Use Stability","Long-Term Stability","Photostability"]},
        {"label":"Storage Services","subSubcategories":["Ambient","Controlled Room Temperature","Cryogenic","Frozen (-20°C)","Refrigerated (2-8°C)","Ultra-Low (-80°C)"]},
    ],
    "Statistics & Data Science": [
        "Bayesian Statistics",
        "Biostatistics & Clinical Trial Statistics",
        "CMC & Manufacturing Statistics",
        "Data Analytics & Visualization",
        "Data Science & AI",
        "Real-World Evidence (RWE) Analytics",
        "Statistical Analysis Plans (SAPs)",
        "Statistical Modeling & Simulation",
        "Statistical Programming",
        "Study Design & Power Calculations",
    ],
    "Storage, Distribution & Logistics": [
        {"label":"Distribution & Logistics","subSubcategories":["Clinical Trial Logistics","Cold Chain Solutions","Commercial Distribution","Depot Services","Global Distribution"]},
        {"label":"Qualification & Monitoring","subSubcategories":["Distribution Qualification","Shipping Validation","Temperature Mapping Studies"]},
        {"label":"Storage","subSubcategories":["≤ -20°C","≤ -60°C","2-8°C","Ambient","Cryogenic"]},
    ],
    "Technology Transfer": [
        "Analytical Method Transfer",
        "Drug Product Manufacturing Transfer",
        "Drug Substance Manufacturing Transfer",
        "Process Development & Scale-Up",
        "Quality Control Method Transfer",
        "Research & Development Technology Transfer",
        "Site-to-Site Technology Transfer",
        "Technology Transfer Planning & Execution",
        "Technology Transfer Qualification & Validation",
    ],
    "Therapeutic Areas": [
        "Cardiology",
        "Dermatology",
        "Endocrinology",
        "Epidemiology",
        "Gastroenterology",
        "Hematology",
        "Hepatology",
        "Immuno-Oncology",
        "Men's Health",
        "Metabolic & Endocrine",
        "Nephrology",
        "Neurology & Psychiatry",
        "Oncology",
        "Ophthalmology",
        "Pediatrics",
        "Respiratory",
        "Rheumatology",
        "Urology",
        "Women's Health",
    ],
    "Translation & Localization Services": [
        "Interpretation Services",
        "Labeling & Packaging Translations",
        "Linguistic Validation",
        "Medical & Scientific Translations",
        "Patient-Facing Materials Translation",
        "Regulatory & Submission Translations",
        "Simultaneous & Consecutive Interpretation",
        "Technical & CMC Translations",
        "Website & Digital Content Localization",
    ],
    "Utilities & Critical Systems": [
        "Clean Steam",
        "Compressed Air",
        "HVAC",
        "Nitrogen Systems",
        "Process Gases",
        "Purified Water",
        "Utilities & Critical Systems",
        "Utility Monitoring",
        "Utility Qualification",
        "Water Systems",
        "WFI",
    ],
    "Validation & Qualification Services": [
        "Building Systems",
        "Cleaning",
        "Computer Systems",
        "Environmental Control Systems",
        {"label":"Equipment","subSubcategories":["Facility","Laboratory","Manufacturing","Packaging","Warehouse"]},
        "Facility",
        "Manufacturing Process",
        "Master Plans",
        "Protocol and Report Writing",
        "Shipping Validation",
        "Water Systems",
    ],
    "Viral Safety Services": [
        "Cell Bank & Virus Seed Safety Testing",
        "Viral Clearance Validation",
        "Viral Detection & Identification",
        "Viral Inactivation Studies",
        "Viral Removal Studies",
        "Viral Safety Risk Assessments",
    ],
    "Water & Sterile Solutions": [
        {"label":"Applications & Uses","subSubcategories":["Cell Culture & Bioprocessing","Cleaning & Equipment Rinsing","GMP Manufacturing","Inhalation Products","Irrigation","Laboratory & Analytical Use","Medical Device Manufacturing","Ophthalmic Products","Parenteral Drug Manufacturing","Reconstitution & Dilution"]},
        "Bacteriostatic Water for Injection",
        "Distilled Water",
        "Purified Water",
        "Saline Solutions",
        "Sterile Water for Inhalation",
        "Sterile Water for Injection",
        "Sterile Water for Irrigation",
        "Water for Injection (WFI)",
    ],
};

export const DEFAULT_CONSULTING_CATEGORIES: CategoriesDict = {
    "Advisory Board": [
        "Clinical",
        "CMC",
        "Labeling",
        "Regulatory",
        "Target Selection",
    ],
    "Analytical Comparability": [],
    "Analytical Methods": [
        {"label":"Analytical Strategy & Consulting","subSubcategories":["Analytical Characterization & Control Strategies","Analytical Method Development & Optimization","Analytical Method Qualification & Validation","Analytical Method Transfer","Analytical Troubleshooting & Investigations","Comparability Assessments","Impurity Characterization & Control","Potency Assay Strategy & Development","Specification Development &Justification","Stability-Indicating Methods"]},
        {"label":"Specialized Analytical Expertise","subSubcategories":["Cell & Virus Banks","Endotoxin & Microbiology","Low Endotoxin Recovery Studies (LER)","Raw Materials & Excipients","Reference Standards","Sterility Testing"]},
        {"label":"Therapeutic Modalities","subSubcategories":["Antibody-Drug Conjugates (ADCs)","Cell Therapies","Gene & Viral Vector Therapies","Monoclonal & Multispecific Antibodies","Radiopharmaceuticals","RNA & Oligonucleotide Therapies","Small Molecules & Peptides","Vaccines & Oncolytic Viruses"]},
    ],
    "Artificial Intelligence": [
        {"label":"AI Strategy & Implementation","subSubcategories":["AI Change Management & Adoption","AI Data Engineering & Infrastructure","AI Governance & Compliance","AI Implementation & Integration","AI Readiness & Opportunity Assessment","AI Strategy & Roadmapping","AI Validation & GxP Compliance"]},
        {"label":"AI Technologies & Capabilities","subSubcategories":["AI Agents & Enterprise Solutions","AI Automation & Intelligent Workflows","Generative AI & Large Language Models","Machine Learning & Predictive Modeling"]},
        {"label":"Life Sciences AI Applications","subSubcategories":["Clinical Development & Operations","CMC & Technical Development","Drug Discovery & Preclinical Development","Manufacturing & Process Optimization","Medical Affairs & Commercial Operations","Pharmacovigilance & Drug Safety","Quality Assurance & Quality Control","Regulatory Affairs & Intelligence","Supply Chain & Logistics"]},
    ],
    "Asset Evaluation": [],
    "Auditing & Inspection Readiness": [
        "GCP",
        "GLP",
        "GMP",
        "ISO",
        "Mock Inspections",
        "Remediation Support",
        "Supplier",
    ],
    "Automation": [
        {"label":"Automation Applications","subSubcategories":["Equipment Automation","Facility & Building Automation","Laboratory Automation","Manufacturing & Process Automation","Quality Control & Testing Automation","Utilities Automation","Warehouse & Logistics Automation"]},
        {"label":"Specialized Automation Expertise","subSubcategories":["Automation Implementation & Integration","Automation Strategy & Roadmapping","Automation System Design & Selection","Automation Validation & Qualification","Industrial Robotics & Robotic Systems","Laboratory Automation & Instrument Integration","Manufacturing Execution Systems (MES)","Process Control Systems (PLC","SCADA & DCS)"]},
    ],
    "Bioinformatics": [
        "Bioinformatics Pipeline Development & Validation",
        "Bioinformatics Strategy & Consulting",
        "Biomarker Discovery & Development",
        "Clinical & Translational Bioinformatics",
        "Computational Biology",
        "Genomics & NGS Analysis Strategy",
        "Multi-Omics Integration & Interpretation",
        "Transcriptomics & Single-Cell Analysis",
        "Variant Analysis & Interpretation",
    ],
    "Business Development & Partnering": [
        "Business Development",
        "Corporate Strategy",
        "Investment & Financing",
        "Licensing & Partnerships",
        "Mergers & Acquisitions",
        "Partnering & Networking",
        "Startups & Emerging Biotech",
        "Venture Capital",
    ],
    "Commercialization": [
        "Commercial Readiness & Organizational Planning",
        "Commercial Strategy & Planning",
        "Competitive Intelligence & Market Assessment",
        "Go-to-Market & Launch Strategy",
        "Health Economics & Outcomes Research (HEOR)",
        "Licensing & Commercial Partnerships",
        "Lifecycle Management & Market Expansion",
        "Market Access & Reimbursement",
        "Market Research & Forecasting",
        "Pricing & Contracting Strategy",
        "Product Positioning & Differentiation",
        "Sales & Marketing Strategy",
    ],
    "Compatibility (In-Use) Studies": [],
    "Consent Decree & Warning Letters": [],
    "Contract Manufacturing Site Management": [],
    "Contract Research Site Management": [],
    "Digital Systems & Technology": [
        "CRM Systems",
        "Data Integration",
        "Document Management Solutions",
        "ERP Systems",
        "LIMS",
        "Process Automation",
        "QMS & Change Control Systems",
        "Reporting & Analytics",
        "System Implementation",
        "System Validation",
    ],
    "Drug Discovery & Target Selection": [
        "Drug Discovery Strategy & Planning",
        "Hit Identification & Lead Optimization",
        "Preclinical Candidate Selection",
        "Target Identification & Validation",
        "Translational Research & Biomarker Strategy",
    ],
    "Due Diligence": [],
    "Engineering": [
        "Computer Systems",
        "Equipment",
        "Facility",
        "Laboratory Systems & Design",
        "Process",
        "Warehouse",
    ],
    "Environmental Impact Assessments": [],
    "Environmental Monitoring & Testing": [],
    "Extractables & Leachables": [
        "Container Closure & Packaging Systems",
        "E&L Risk Assessments",
        "E&L Strategy & Regulatory Guidance",
        "E&L Study Design & Data Interpretation",
        "Single-Use Systems & Manufacturing Components",
        "Toxicological Risk Assessments",
    ],
    "Facility Design & Qualification": [
        "Cleanrooms & Controlled Environments",
        "Drug Product & Fill-Finish Facilities",
        "Drug Substance Manufacturing Facilities",
        "Facility Commissioning",
        "Packaging Facilities",
        "Pharmaceutical Water Systems",
        "Qualification & Validation",
        "Research & Laboratory Facilities",
        "Utilities & Critical Systems",
        "Warehousing & Storage Facilities",
    ],
    "Facility Maintenance & Support": [
        "Building Automation & Control Systems",
        "Critical Utilities",
        "Equipment Reliability & Asset Management",
        "Facility Maintenance Strategy & Optimization",
        "Facility Troubleshooting & Technical Support",
        "GMP Facility Maintenance & Compliance",
        "HVAC & Cleanroom Systems",
        "Preventive & Predictive Maintenance",
    ],
    "Formulation Development": [
        "Biologics & Protein Formulations",
        "Cell & Gene Therapy Formulations",
        "Drug-Device & Container Compatibility",
        "Formulation Characterization & Stability Studies",
        "Formulation Optimization & Excipient Selection",
        "Injectable & Sterile Formulations",
        "Lipid Nanoparticle (LNP) & Advanced Delivery Systems",
        "Oral & Solid Dosage Formulations",
        "RNA & Nucleic Acid Formulations",
        "Small Molecule Formulations",
        "Topical",
        "Transdermal & Inhalation Formulations",
    ],
    "Genomics & Precision Medicine": [
        "Biomarker Discovery & Development",
        "Clinical Genomics & Translational Research",
        "Companion Diagnostics Strategy & Development",
        "Genomics & Genomic Data Interpretation",
        "Patient Stratification & Precision Medicine Strategy",
        "Pharmacogenomics",
    ],
    "GMO Applications": [],
    "Import & Export Services": [
        "Controlled substance import/export",
        "Cross-border GMP shipments",
        "Customs clearance",
        "In-country import licensing",
        "Product registration logistics",
        "Trade compliance",
    ],
    "Impurity Strategy & Risk Assessment": [
        "Characterization & Qualification",
        "Elemental Impurities (ICH Q3D)",
        "Genotoxic & Mutagenic Impurities (ICH M7)",
        "Impurity Identification",
        "Impurity Risk Assessment & Control Strategy",
        "In Silico Impurity Assessments",
        "Nitrosamine Risk Assessment & Control",
        "Organic Impurities & Degradation Products",
        "Residual Solvents (ICH Q3C)",
        "Toxicological Risk Assessment",
    ],
    "In Country Representative": [],
    "In Country Testing": [],
    "Integrated Control Strategy Development": [
        "Analytical Control Strategy",
        "Critical Quality Attributes (CQAs) & Risk Assessment",
        "Drug Substance & Drug Product Control Strategies",
        "Manufacturing Process Control Strategy",
        "Material & Excipient Control Strategy",
        "Microbial & Contamination Control Strategy",
        "Process Monitoring & Continued Process Verification",
        "Specification & Acceptance Criteria Strategy",
        "Stability & Lifecycle Control Strategy",
    ],
    "Interim Functional Leadership": [],
    "Key Opinion Leaders (KOLs)": [
        "Advisory Boards",
        "KOL Identification",
        "KOL Mapping",
        "Scientific Engagement",
        "Speaker Programs",
    ],
    "Labeling Requirements & Design": [
        "Global Labeling Strategy & Regulatory Requirements",
        "Labeling Compliance & Lifecycle Management",
        "Labeling Translation & Localization",
        "Medical Device Labeling & UDI Compliance",
        "Package Inserts & Instructions for Use (IFUs)",
        "Product Labeling & Artwork Development",
    ],
    "Legal & Intellectual Property": [
        {"label":"Areas of Expertise","subSubcategories":["Contracts & Agreements","Freedom to Operate (FTO)","IP Due Diligence","Licensing & Technology Transfer","Litigation Support","Patent Filing & Prosecution","Patent Strategy","Trademarks"]},
        {"label":"Jurisdiction Expertise","subSubcategories":["Africa","Asia","Australia","Europe","Latin America","Middle East","North America","Switzerland","UK"]},
    ],
    "Lot Release Program": [
        "Global Lot Release Strategy & Compliance",
        "Lot Release Program Development & Implementation",
        "Lot Release Testing Strategy & Requirements",
        "National Control Laboratory (NCL) & Official Control Authority Batch Release (OCABR)",
        "Regulatory Agency Coordination",
    ],
    "Manufacturing Capacity Planning": [
        "Capacity Modeling & Production Forecasting",
        "CDMO & Outsourcing Strategy",
        "Commercial Manufacturing Readiness",
        "Demand & Supply Planning",
        "Facility Capacity & Utilization Optimization",
        "Manufacturing Network Strategy",
        "Technology Transfer & Capacity Expansion Planning",
    ],
    "Material Sciences": [
        "Biomaterials & Biocompatibility",
        "Material Characterization & Performance",
        "Material Compatibility & Interaction Studies",
        "Material Degradation & Stability",
        "Material Failure Analysis & Troubleshooting",
        "Material Selection & Qualification",
        "Polymer & Elastomer Sciences",
        "Surface Chemistry & Material Properties",
    ],
    "Medical Affairs": [
        "Advisory Boards",
        "Evidence Generation",
        "Field Medical / MSL Programs",
        "KOL Engagement",
        "Medical Education",
        "Medical Information",
        "Medical Strategy",
        "Publication Planning",
        "Real-World Evidence",
        "Scientific Communications",
    ],
    "Medical Devices": [
        {"label":"Device Area","subSubcategories":["Companion Diagnostics","Diagnostics","Imaging","Implantable","Medical Equipment","Single Use","Software","Surgical Devices"]},
        {"label":"Device Services","subSubcategories":["Audits","Clinical Trials","Data Management","Design. Development","Model Selection","Pharmacovigilance","Post‑Market Surveillance","Project Management","Protocol Writing","Software for Devices","SOP Drafting & Review","Trial Planning & Management","Validation","Vendor Management"]},
        {"label":"Expertise","subSubcategories":["CE Marking or Equivalents","Clinical Evaluation Reports (CER)","Clinical Trials","Data Management","Design Dossiers","ISO 13485","Process / Sterilization / Packaging Validation (ISO)","QMS for Devices (ISO)","Risk Management (ISO)","SaMD / Digital Health Compliance (IEC)","Technical Files","Usability Engineering (IEC)","Validation"]},
        {"label":"Therapeutic Area","subSubcategories":["Cardiovascular","CNS","Dermatology","Infectious Disease","Men's Health","Ophthalmology","Respiratory","Women's Health"]},
    ],
    "Medical Writing": [
        "Clinical Writing",
        "CSR Writing",
        "CTD Documentation",
        "Investigator Brochures",
        "Medical Communications",
        "Protocol Writing",
        "Regulatory Writing",
        "Scientific Publications",
    ],
    "Microbial Control & Sterility Assurance": [
        "Aseptic Processing & Sterility Assurance",
        "Cleanroom & Environmental Monitoring Strategy",
        "Contamination Control Strategy (CCS)",
        "Microbial Excursion Investigations & Remediation",
        "Microbial Risk Assessment & Control",
        "Pharmaceutical Water & Critical Utility Microbiology",
        "Sterilization & Disinfection Strategies",
    ],
    "Nonclinical & Translational Sciences": [
        "DMPK & ADME Strategy",
        "In Silico Modeling & Predictive Toxicology",
        "Nonclinical Development Strategy",
        "Nonclinical Study Design & Regulatory Support",
        "Pharmacology & Toxicology",
        "Toxicological Risk & Safety Assessments",
        "Translational Medicine & Biomarker Strategy",
    ],
    "Pharmacovigilance & Post-Marketing Surveillance": [
        "Aggregate Safety Reporting",
        "Global Pharmacovigilance Compliance & EU QPPV",
        "Pharmacovigilance Audits & Inspection Readiness",
        "Pharmacovigilance Strategy & Program Development",
        "Pharmacovigilance Systems & Process Optimization",
        "Post-Marketing Safety Surveillance",
        "Safety Signal Detection & Risk Management",
    ],
    "Process Characterization Studies": [
        "Critical Process Parameters (CPPs) & Risk Assessment",
        "Design of Experiments (DoE) & Statistical Analysis",
        "Process Characterization Data Analysis & Interpretation",
        "Process Characterization Strategy & Study Design",
        "Process Robustness & Operating Ranges",
        "Process Scale-Up & Comparability",
    ],
    "Product & Modality Expertise": [
        "Biologics",
        "Biosimilars",
        "Blood & Plasma Products",
        "Cell Therapy",
        "Combination Products",
        "Companion Diagnostics",
        "Gene Therapy",
        "Medical Devices",
        "Radiopharmaceuticals",
        "RNA Therapeutics",
        "Small Molecules",
        "Vaccines",
    ],
    "Project & Program Management": [
        "Assessment & Prioritization",
        "Automation & Digital Transformation Programs",
        "Capital & Equipment Projects",
        "Clinical & Nonclinical Program Management",
        "CMC & Technical Operations Program Management",
        "Facility",
        "Manufacturing & Technology Transfer Project Management",
        "Planning & Governance",
        "Portfolio Strategy",
        "Program Strategy",
        "Project Scheduling",
        "Resource & Risk Management",
    ],
    "Quality & Compliance": [
        "CAPA & Investigation Support",
        "Data Integrity & Verification",
        "Deviation",
        "GMP/GxP Training & Compliance Programs",
        "Qualified Person (QP) Support",
        "Quality Assurance & GMP/GxP Compliance",
        "Quality Audits & Inspection Readiness",
        "Quality Management Systems (QMS) Design & Optimization",
        "Quality Risk Management & Compliance Strategy",
        "SOP Development & Documentation Management",
        "Supplier Qualification & Oversight",
    ],
    "Radiopharmaceuticals": [
        "CDMO Selection",
        "Clinical Development & Regulatory Strategy",
        "Dosimetry & Biodistribution",
        "GMP Manufacturing & CMC Strategy",
        "Manufacturing Network & Supply Chain Strategy",
        "PET/SPECT Imaging & Applications",
        "Qualification & Oversight",
        "Radioisotope Selection & Radiochemistry",
        "Radiolabeling & Process Development",
        "Radiopharmaceutical Development Strategy",
    ],
    "Raw Materials, Excipients & Components": [
        "Cell & Virus Banks",
        "Lipids & LNP Components",
        "Material Selection & Qualification Strategy",
        "Novel & Specialized Excipients",
        "Polymers & Specialty Materials",
        "Raw Materials & Excipients",
        "Single-Use Systems & Components",
        "Solvents & Process Chemicals",
    ],
    "Reference Standards": [
        "Lifecycle Management",
        "Pharmacopeial Standards",
        "Qualification & Characterization",
        "Reference Standard Strategy",
    ],
    "Regulatory Sciences": [
        {"label":"Development Documentation","subSubcategories":["Protocol Writing & Review","Study & Protocol Design"]},
        {"label":"Expedited Programs","subSubcategories":["Accelerated Approval","Breakthrough Therapy","Fast Track","Orphan Drug Designation","PRIME"]},
        {"label":"Global Regulatory Expertise","subSubcategories":["Africa","Asia","Australia & New Zealand","Europe","Middle East","North America","South America","Switzerland","UK"]},
        "GMO Applications & Environmental Risk Assessments",
        {"label":"Health Authority Interactions","subSubcategories":["FDA Advisory Committee Support","Health Authority Meetings","In-Country Agent & Representative"]},
        {"label":"Regulatory Challenges & Remediation","subSubcategories":["CAPA & Corrective Actions","Clinical Holds","Inspection Findings Remediation","Regulatory Deficiency Management"]},
        {"label":"Regulatory Strategy","subSubcategories":["Clinical Strategy","CMC Strategy","Due Diligence","Preclinical & Nonclinical Strategy"]},
        {"label":"Regulatory Submissions","subSubcategories":["ANDA","Annual Reports or Equivalent","BLA","CTA or Equivalent","IND","MAA or Equivalent","NDA","NDS","Supplements/Variations"]},
        {"label":"Submission Authoring & Review","subSubcategories":["CTD Authoring & Review (Clinical)","CTD Authoring & Review (CMC)","CTD Authoring & Review (Nonclinical)"]},
    ],
    "Research & Development": [
        {"label":"Clinical Development","subSubcategories":["Clinical Development","Patient Support","Protocol Writing","Trial Planning & Management"]},
        {"label":"Data & Evidence Generation","subSubcategories":["Biostatistics","Data Management","Real World Evidence"]},
        {"label":"Discovery & Translational Sciences","subSubcategories":["Lead Optimization","Literature Screening","Pharmacology & Toxicology","Target Identification & Optimization","Translational Sciences"]},
        {"label":"Nonclinical Development","subSubcategories":["Nonclinical Development","Preclinical Research","Study Design"]},
        {"label":"Post-Marketing Surveillance","subSubcategories":["Contract Support","Project Management","Vendor Management","Vendor Selection"]},
        {"label":"Safety & Surveillance","subSubcategories":["EU QPPV or Equivalent","Pharmacovigilance & Post-Marketing Surveillance"]},
    ],
    "Risk Assessments": [
        "Contamination Control & Microbial Risk Assessments",
        "Environmental & Facility Risk Assessments",
        "Formulation & Excipient Risk Assessments",
        "Impurity & Toxicological Risk Assessments",
        "Manufacturing Process Risk Assessments",
        "Quality Risk Management (ICH Q9)",
        "Raw Materials & Component Risk Assessments",
        "Sterility Assurance Risk Assessments",
    ],
    "Stability Stragegy & Studies": [
        {"label":"Stability Conditions","subSubcategories":["Controlled Room Temperature","Frozen","Refrigerated","Ultra Cold"]},
        {"label":"Stability Studies","subSubcategories":["Accelerated & Long-Term Studies","Forced Degradation & Stress Testing","In-Process Hold Time Studies","In-Use & Hold-Time Stability Studies","Photostability Studies","Short-Term Storage","Stability Data Analysis & Shelf-Life Assessment","Stability Program Design","Stability Program Design & Strategy"]},
    ],
    "Statistics & Data Science": [
        "Bayesian Statistics",
        "Clinical Trial Statistics",
        "CMC Statistics",
        "Data Analytics",
        "Data Science & AI",
        "Real-World Evidence Analytics",
        "Statistical Analysis Plans (SAPs)",
        "Study Design & Power Calculations",
        "Trial Design",
    ],
    "Sterile Filter Validation": [
        "Annex 1 Compliance",
        "Bacterial Retention Studies",
        "Extractables & Leachables Assessment",
        "Filter Sizing Studies",
        "Product Compatibility",
        "Validation Strategy",
    ],
    "Storage & Distribution Qualification": [
        "Cold Chain Qualification & Validation",
        "GDP Compliance",
        "Shipping & Transport Validation",
        "Storage Facility & Equipment Qualification",
        "Temperature Excursion Assessment",
        "Temperature Mapping Studies",
    ],
    "Supply Chain & Logistics": [
        "Clinical Trial & Biospecimen Logistics",
        "Cold Chain & Temperature-Controlled Logistics",
        "Export & Customs Compliance",
        "Global Distribution & Logistics",
        "Good Distribution Practice (GDP) Compliance",
        "Import",
        "Inventory & Supply Planning",
        "Serialization & Traceability",
        "Supply Chain Risk Management & Business Continuity",
        "Supply Chain Strategy & Optimization",
    ],
    "Technical Writing": [
        "Clinical",
        "CMC",
        "Medical Writing",
        "Non-Clinical",
    ],
    "Technology & Software": [
        "AI & Advanced Analytics",
        "Clinical Technology Platforms",
        "Computer System Validation (CSV) & Assurance (CSA)",
        "Data Governance & Management",
        "Digital Quality Systems (eQMS)",
        "Digital Transformation & Technology Strategy",
        "Implementation & Integration",
        "Laboratory Informatics (LIMS & ELN)",
        "Manufacturing Systems (MES & eBR)",
        "Regulatory Information & Document Management Systems",
        "System Selection",
    ],
    "Technology Transfer & Process Development": [
        "Process Characterization",
        "Process Development",
        "Process Optimization",
        "Process Validation",
        "Scale-Up",
        "Technology Transfer",
    ],
    "Therapeutic Areas": [
        "Cardiology",
        "Dermatology",
        "Endocrinology",
        "Epidemiology",
        "Gastroenterology",
        "Hematology",
        "Hepatology",
        "Infectious Diseases",
        "Men's Health",
        "Metabolic & Endocrine",
        "Nephrology",
        "Neurology & Psychiatry",
        "Oncology",
        "Ophthalmology",
        "Other",
        "Pediatrics",
        "Respiratory",
        "Rheumatology",
        "Urology",
        "Women's Health",
    ],
    "Translations & Interpretation Services": [
        "Clinical Trial Translation",
        "Labeling Translation",
        "Linguistic Validation",
        "Medical Writing Translation",
        "Regulatory Document Translation",
        "Scientific & Technical Translation",
        "Verbal Interpretation",
    ],
    "Utilities & Critical Systems": [
        "Clean Steam Systems",
        "Compressed Air & Process Gases",
        "HVAC & Environmental Control Systems",
        "Pharmaceutical Water Systems (Purified Water & WFI)",
        "Utility Monitoring & Control Strategies",
        "Utility Qualification & Validation",
        "Utility System Design & Optimization",
        "Utility Troubleshooting & Compliance",
    ],
    "Validation": [
        "Analytical Method Validation",
        "Automation Validation",
        "Cleaning Validation",
        "Computer System Validation (CSV)",
        "Environmental Control Validation",
        "Equipment Qualification",
        "Facility Qualification",
        "Laboratory System Validation",
        "Process Validation",
        "Protocol & Report Writing",
        "Shipping Validation",
        "Validation Master Plans (VMP)",
    ],
    "Viral Safety & Clearance": [
        "Adventitious Agent Risk Assessment & Control",
        "Viral Clearance Study Design & Validation",
        "Viral Inactivation & Removal Strategies",
        "Viral Safety Program Development & Oversight",
        "Viral Safety Risk Assessments",
        "Viral Safety Strategy & Regulatory Compliance",
    ],
};

export const DEFAULT_EVENTS_CATEGORIES: CategoriesDict = {
    "AI, Data Science & Digital Health": [
        "AI in Clinical Research",
        "AI in Drug Discovery & Development",
        "AI in Manufacturing & Quality",
        "AI in Medical Affairs & Commercial Operations",
        "AI in Regulatory Affairs",
        "Bioinformatics & Computational Biology",
        "Data Science & Predictive Analytics",
        "Digital Health & Therapeutics",
        "Generative AI & Automation",
        "Wearables & Remote Monitoring",
    ],
    "Facilities, Engineering & Operations": [
        "Automation",
        "Building Systems & Controls",
        "Calibration",
        "Environmental Monitoring",
        "GMP Facilities",
        "Laboratory Equipment",
        "Maintenance & Reliability",
        "Manufacturing Equipment",
        "Preventive Maintenance",
        "Utilities",
    ],
    "GMP & Quality Assurance": [
        "Audits & Inspection Readiness",
        "CAPA & Investigations",
        "Computer System Validation (CSV) & Software Assurance (CSA)",
        "Data Integrity & Documentation",
        "Deviation Management",
        "GMP Compliance & Quality Systems",
        "Process Validation & Qualification",
        "Quality Risk Management",
        "Sterility Assurance & Contamination Control",
        "Supplier Quality & Oversight",
    ],
    "Intellectual Property": [
        "IP Strategy & Management",
        "Licensing & Technology Transfer",
        "Patents & Patent Protection",
    ],
    "Labeling & Content Management": [
        "Artwork & Packaging Labeling",
        "Electronic Labeling (eLabeling)",
        "Medical Device Labeling & UDI",
        "Pharmaceutical Labeling",
        "Regulatory Content & Structured Authoring",
    ],
    "Manufacturing, CMC & Quality": [
        "Analytical Comparability",
        "Analytical Development",
        "Aseptic Processing & Sterile Manufacturing",
        "CMC Strategy & Development",
        "Continuous Manufacturing & PAT",
        "Formulation & Drug Delivery",
        "GMP Compliance",
        "Potency Assays",
        "Process Development",
        "Process Validation",
        "Quality Assurance",
        "Quality Control",
        "Stability Studies",
        "Technology Transfer",
    ],
    "Market Access & HEOR": [
        "Health Economics & Outcomes Research (HEOR)",
        "Health Technology Assessment (HTA)",
        "Market Access & Payer Strategy",
        "Pricing & Reimbursement",
        "Real-World Evidence & Value Demonstration",
    ],
    "Medical Affairs & Scientific Communications": [
        "Evidence Generation & Scientific Exchange",
        "Medical Affairs Strategy",
        "Medical Education & HCP Engagement",
        "Medical Science Liaison (MSL) Activities",
        "Scientific Communications & Publications",
    ],
    "Medical Devices": [
        {"label":"Device Types","subSubcategories":["Companion Diagnostics","Digital Health & Software as a Medical Device (SaMD)","Drug-Device Combination","Imaging Technologies","Implantable Devices","In Vitro Diagnostics (IVD)","Medical Equipment","Single-Use Devices","Surgical Devices"]},
        {"label":"Emerging Technologies","subSubcategories":["Ablation Technologies","AI for Medical Devices","Connected Devices","Remote Monitoring","Robotics","Wearable Devices"]},
        {"label":"Industry & Regulatory","subSubcategories":["Clinical Development & Evaluation","Device Design & Development","Device Manufacturing & Quality","Market Access & Reimbursement","Post-Market Surveillance & Vigilance","Regulatory Affairs & Compliance"]},
        {"label":"Therapeutic Applications","subSubcategories":["Cardiovascular Devices","Critical Care & Respiratory Devices","Dermatology & Aesthetic Devices","Diabetes & Metabolic Devices","Diagnostic & Imaging Devices","Neurology & Neurostimulation Devices","Ophthalmic Devices","Orthopedic & Musculoskeletal Devices","Surgical & Interventional Devices","Women's Health & Reproductive Devices"]},
    ],
    "Pharmaceutical Industry & Business Events": [
        "Business Development & Partnering",
        "CDMO & Outsourcing",
        "Industry Conferences & Trade Shows",
        "Industry Networking",
        "Pharmaceutical Supply Chain",
    ],
    "Regulatory Affairs": [
        "Clinical Regulatory Affairs",
        "CMC Regulatory Affairs",
        "Pharmacovigilance & Drug Safety",
        "Regulatory Intelligence & Policy",
        "Regulatory Labeling & Product Information",
        "Regulatory Submissions & Approvals",
    ],
    "Research & Development": [
        "ADME & Toxicology",
        "Bioinformatics & Computational Biology",
        "Biomarkers & Diagnostics",
        "Clinical Research & Development",
        "DMPK",
        "Drug Discovery & Preclinical Development",
        "Epidemiology & Population Health",
        "Translational & Precision Medicine",
    ],
    "Supply Chain, Logistics & Storage": [
        "Clinical Trial Supply & Logistics",
        "Cold Chain",
        "Cryogenic Storage & Logistics",
        "Distribution & Serialization",
        "Packaging",
        "Supply Chain Strategy & Management",
        "Warehousing & Storage",
    ],
    "Therapeutic Areas": [
        "Cardiovascular Diseases",
        "Dermatology",
        "Gastroenterology & Hepatology",
        "Hematology",
        "Immunology & Autoimmune Diseases",
        "Infectious Diseases",
        "Men's Health",
        "Metabolic & Endocrine Disorders",
        "Nephrology",
        "Neurology & Psychiatry",
        "Oncology",
        "Ophthalmology",
        "Rare Diseases",
        "Respiratory Diseases",
        "Women's Health",
    ],
    "Therapeutic Modalities & Technologies": [
        "Antibodies & Bispecifics",
        "Antibody-Drug Conjugates (ADCs)",
        "Biosimilars",
        "Cell Therapies",
        "Drug Delivery Technologies",
        "Gene Editing",
        "Gene Therapies",
        "Microbiome Therapeutics",
        "Nucleic Acid Therapeutics",
        "Peptide & Protein Therapeutics",
        "Personalized Medicines",
        "Radiopharmaceuticals",
        "Small Molecule Therapeutics",
        "Vaccines",
        "Viral & Oncolytic Therapies",
    ],
};

export const DEFAULT_JOBS_CATEGORIES: CategoriesDict = {
    "Administration": [],
    "Analytical Sciences": [],
    "Artificial Intelligence & Bioinformatics": [],
    "Business Development": [],
    "Clinical Operations": [],
    "Clinical Research & Development": [],
    "Drug Discovery": [],
    "Engineering": [],
    "Facilities & Building Systems": [],
    "Finance": [],
    "Formulation & Development": [],
    "Health Technology & Market Access": [],
    "Human Resources & People Management": [],
    "Information Technology": [],
    "Legal": [],
    "Manufacturing & Technical Operations": [],
    "Manufacturing Sciences & Technology": [],
    "Market Access": [],
    "Marketing": [],
    "Pharmacology": [],
    "Pre Clinical Research & Development": [],
    "Product Development": [],
    "Project Or Program Management": [],
    "Quality & Compliance": [],
    "Quality Control": [],
    "Regulatory": [],
    "Sales": [],
    "Toxicology": [],
    "Translational Sciences": [],
    "Validation": [],
};

export function normalizeGroupKey(group?: string): "business" | "consulting" | "events" | "jobs" | null {
    if (!group) return null;
    const g = group.trim().toLowerCase().replace(/[_\s-]+/g, "");
    if (g.includes("business")) return "business";
    if (g.includes("consult")) return "consulting";
    if (g.includes("event")) return "events";
    if (g.includes("job")) return "jobs";
    return null;
}

function cloneCategoriesDict(source: CategoriesDict): CategoriesDict {
    const copy: CategoriesDict = {};
    for (const [key, entries] of Object.entries(source)) {
        copy[key] = (entries || []).map((entry) => {
            if (typeof entry === "string") return entry;
            return {
                label: entry.label,
                subSubcategories: Array.isArray(entry.subSubcategories) ? [...entry.subSubcategories] : [],
            };
        });
    }
    return copy;
}

export function sortCategoriesDict(source: CategoriesDict): CategoriesDict {
    const sorted: CategoriesDict = {};
    const sortedKeys = Object.keys(source).sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: "base" })
    );

    for (const key of sortedKeys) {
        const entries = source[key] || [];
        const sortedEntries = [...entries].sort((a, b) => {
            const labelA = getSubLabel(a);
            const labelB = getSubLabel(b);
            return labelA.localeCompare(labelB, undefined, { sensitivity: "base" });
        }).map((entry) => {
            if (typeof entry === "string") return entry;
            return {
                label: entry.label,
                subSubcategories: Array.isArray(entry.subSubcategories)
                    ? [...entry.subSubcategories].sort((a, b) =>
                          a.localeCompare(b, undefined, { sensitivity: "base" })
                      )
                    : [],
            };
        });

        sorted[key] = sortedEntries;
    }

    return sorted;
}

export function buildCategoryDocId(
    group: string,
    category: string,
    subcategory?: string,
    subSubcategory?: string
): string {
    const cleanGroup = (group || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
    const cleanCat = (category || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
    const cleanSub = (subcategory && subcategory.trim() !== "-")
        ? subcategory.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_")
        : "";
    const cleanSubSub = (subSubcategory && subSubcategory.trim() !== "-")
        ? subSubcategory.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_")
        : "";

    let id = `cat_${cleanGroup}_${cleanCat}`;
    if (cleanSub) id += `_${cleanSub}`;
    if (cleanSubSub) id += `_${cleanSubSub}`;
    return id.replace(/_+/g, "_").replace(/_$/, "");
}

export function findMatchingCategoryKey(dict: CategoriesDict, name: string): string | undefined {
    const norm = (name || "").trim().toLowerCase();
    if (!norm) return undefined;

    // 1. Exact match (case-insensitive)
    const exact = Object.keys(dict).find((k) => k.trim().toLowerCase() === norm);
    if (exact) return exact;

    // 2. Normalized match (handling & vs and, punctuation, spacing)
    const simplify = (s: string) =>
        s
            .toLowerCase()
            .replace(/\band\b/g, "&")
            .replace(/[^a-z0-9&]/g, "")
            .trim();

    const normSimp = simplify(name);
    if (!normSimp) return undefined;

    return Object.keys(dict).find((k) => simplify(k) === normSimp);
}

function removeCategoryFromDict(
    dict: CategoriesDict,
    categoryName: string,
    subList: string[],
    subSubList: string[]
) {
    const matchedKey = findMatchingCategoryKey(dict, categoryName);
    if (!matchedKey) return;

    if (subList.length === 0) {
        delete dict[matchedKey];
        return;
    }

    const subSet = new Set(subList.map((s) => s.toLowerCase()));

    if (subSubList.length === 0) {
        dict[matchedKey] = dict[matchedKey].filter(
            (entry) => !subSet.has(getSubLabel(entry).toLowerCase())
        );
    } else {
        const subSubSet = new Set(subSubList.map((s) => s.toLowerCase()));
        dict[matchedKey] = dict[matchedKey]
            .map((entry) => {
                if (typeof entry !== "string" && subSet.has(entry.label.toLowerCase())) {
                    return {
                        ...entry,
                        subSubcategories: entry.subSubcategories.filter(
                            (ss) => !subSubSet.has(ss.toLowerCase())
                        ),
                    };
                }
                return entry;
            })
            .filter((entry) => {
                if (typeof entry !== "string" && subSet.has(entry.label.toLowerCase())) {
                    return entry.subSubcategories.length > 0;
                }
                return true;
            });
    }
}

export function mergeDirectoryCategories(dbDocs: DirectoryCategoryDoc[]): {
    business: CategoriesDict;
    consulting: CategoriesDict;
    events: CategoriesDict;
    jobs: CategoriesDict;
    allBusiness: CategoriesDict;
    allConsulting: CategoriesDict;
    allEvents: CategoriesDict;
    allJobs: CategoriesDict;
    categoryMetadataMap: Record<string, DirectoryCategoryDoc>;
} {
    const activeBusiness = cloneCategoriesDict(DEFAULT_BUSINESS_CATEGORIES);
    const activeConsulting = cloneCategoriesDict(DEFAULT_CONSULTING_CATEGORIES);
    const activeEvents = cloneCategoriesDict(DEFAULT_EVENTS_CATEGORIES);
    const activeJobs = cloneCategoriesDict(DEFAULT_JOBS_CATEGORIES);

    const allBusiness = cloneCategoriesDict(DEFAULT_BUSINESS_CATEGORIES);
    const allConsulting = cloneCategoriesDict(DEFAULT_CONSULTING_CATEGORIES);
    const allEvents = cloneCategoriesDict(DEFAULT_EVENTS_CATEGORIES);
    const allJobs = cloneCategoriesDict(DEFAULT_JOBS_CATEGORIES);

    const activeDicts = { business: activeBusiness, consulting: activeConsulting, events: activeEvents, jobs: activeJobs };
    const allDicts = { business: allBusiness, consulting: allConsulting, events: allEvents, jobs: allJobs };
    const categoryMetadataMap: Record<string, DirectoryCategoryDoc> = {};

    // Helper to parse comma-separated lists, filtering out empty items and "-"
    const parseList = (val: string): string[] => {
        if (!val || val === "-" || val === "—") return [];
        return val
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s && s !== "-" && s !== "—");
    };

    const getDocTime = (doc: DirectoryCategoryDoc): number => {
        const ts = doc.updatedAt || doc.createdAt;
        if (!ts) return Date.now();
        if (typeof ts.toMillis === "function") return ts.toMillis();
        if (typeof ts.toDate === "function") return ts.toDate().getTime();
        if (typeof ts.seconds === "number") return ts.seconds * 1000;
        const n = new Date(ts).getTime();
        return Number.isNaN(n) ? Date.now() : n;
    };

    // Sort documents chronologically so the latest status always takes precedence
    const sortedDocs = [...dbDocs].sort((a, b) => {
        const tA = getDocTime(a);
        const tB = getDocTime(b);
        if (tA !== tB) return tA - tB;
        const isAInactive = (a.status || "").toLowerCase() === "inactive" || a.isDeleted === true || a.deleted === true;
        const isBInactive = (b.status || "").toLowerCase() === "inactive" || b.isDeleted === true || b.deleted === true;
        if (isAInactive && !isBInactive) return -1;
        if (!isAInactive && isBInactive) return 1;
        return 0;
    });

    sortedDocs.forEach((doc) => {
        const groupKey = normalizeGroupKey(doc.parentCategory || doc.group);
        if (!groupKey) return;

        const targetActiveDict = activeDicts[groupKey];
        const targetAllDict = allDicts[groupKey];
        if (!targetActiveDict || !targetAllDict) return;

        const categoryName = (doc.categoryName || doc.category || "").trim();
        if (!categoryName) return;

        const rawSubcategory = (doc.subcategory || "").trim();
        const rawSubSubcategory = (doc.subSubcategory || "").trim();

        let subList = parseList(rawSubcategory);
        let subSubList = parseList(rawSubSubcategory);

        if (subList.length === 0 && subSubList.length > 0) {
            subList = subSubList;
            subSubList = [];
        }

        // Store metadata
        if (doc.id) {
            categoryMetadataMap[doc.id] = doc;
        }

        const isParentDoc = subList.length === 0;

        if (isParentDoc) {
            categoryMetadataMap[`${groupKey}:${categoryName}`] = {
                ...categoryMetadataMap[`${groupKey}:${categoryName}`],
                ...doc,
            };
        } else {
            // For a subcategory doc, preserve parent category metadata, do NOT overwrite parent status or deletion!
            if (!categoryMetadataMap[`${groupKey}:${categoryName}`]) {
                categoryMetadataMap[`${groupKey}:${categoryName}`] = {
                    group: doc.group,
                    parentCategory: doc.parentCategory,
                    category: categoryName,
                    categoryName: categoryName,
                    status: "Active",
                };
            }
        }

        subList.forEach((sub) => {
            categoryMetadataMap[`${groupKey}:${categoryName}:${sub}`] = doc;
            subSubList.forEach((ss) => {
                categoryMetadataMap[`${groupKey}:${categoryName}:${sub}:${ss}`] = doc;
            });
        });

        // Older changes are already reflected in the snapshot; only their metadata is kept.
        if (getDocTime(doc) < CATEGORY_SNAPSHOT_AT) return;

        const isDeleted = doc.isDeleted === true || doc.deleted === true;
        const isInactive = (doc.status || "Active").toLowerCase() === "inactive" || isDeleted;

        if (isDeleted) {
            // Completely deleted -> remove from active dict AND all dict
            removeCategoryFromDict(targetActiveDict, categoryName, subList, subSubList);
            removeCategoryFromDict(targetAllDict, categoryName, subList, subSubList);
            return;
        }

        if (isInactive) {
            // Inactive (hidden from front, but kept in admin table)
            removeCategoryFromDict(targetActiveDict, categoryName, subList, subSubList);
            const matchedAllKey = findMatchingCategoryKey(targetAllDict, categoryName);
            const actualAllCatKey = matchedAllKey || categoryName;
            if (!targetAllDict[actualAllCatKey]) {
                targetAllDict[actualAllCatKey] = [];
            }
            if (subList.length > 0) {
                const currentEntries = targetAllDict[actualAllCatKey];
                subList.forEach((sub) => {
                    const existingIndex = currentEntries.findIndex(
                        (entry) => getSubLabel(entry).toLowerCase() === sub.toLowerCase()
                    );
                    if (existingIndex === -1) {
                        currentEntries.push(subSubList.length > 0 ? { label: sub, subSubcategories: [...subSubList] } : sub);
                    }
                });
            }
            return;
        }

        // ACTIVE DOCUMENT: Add to both active and all dicts
        // 1. Add to active dict
        const matchedActiveKey = findMatchingCategoryKey(targetActiveDict, categoryName);
        const actualActiveCatKey = matchedActiveKey || categoryName;
        if (!targetActiveDict[actualActiveCatKey]) {
            targetActiveDict[actualActiveCatKey] = [];
        }

        if (subList.length > 0) {
            const currentEntries = targetActiveDict[actualActiveCatKey];
            if (subSubList.length === 0) {
                subList.forEach((sub) => {
                    const existingIndex = currentEntries.findIndex(
                        (entry) => getSubLabel(entry).toLowerCase() === sub.toLowerCase()
                    );
                    if (existingIndex === -1) {
                        currentEntries.push(sub);
                    }
                });
            } else {
                subList.forEach((sub) => {
                    const existingIndex = currentEntries.findIndex(
                        (entry) => getSubLabel(entry).toLowerCase() === sub.toLowerCase()
                    );
                    if (existingIndex === -1) {
                        currentEntries.push({
                            label: sub,
                            subSubcategories: [...subSubList],
                        });
                    } else {
                        const existing = currentEntries[existingIndex];
                        if (typeof existing === "string") {
                            currentEntries[existingIndex] = {
                                label: existing,
                                subSubcategories: [...subSubList],
                            };
                        } else {
                            const existingSet = new Set(existing.subSubcategories.map((s) => s.toLowerCase()));
                            subSubList.forEach((ss) => {
                                if (!existingSet.has(ss.toLowerCase())) {
                                    existing.subSubcategories.push(ss);
                                    existingSet.add(ss.toLowerCase());
                                }
                            });
                        }
                    }
                });
            }
        }

        // 2. Add to all dict
        const matchedAllKey = findMatchingCategoryKey(targetAllDict, categoryName);
        const actualAllCatKey = matchedAllKey || categoryName;
        if (!targetAllDict[actualAllCatKey]) {
            targetAllDict[actualAllCatKey] = [];
        }

        if (subList.length > 0) {
            const currentEntries = targetAllDict[actualAllCatKey];
            if (subSubList.length === 0) {
                subList.forEach((sub) => {
                    const existingIndex = currentEntries.findIndex(
                        (entry) => getSubLabel(entry).toLowerCase() === sub.toLowerCase()
                    );
                    if (existingIndex === -1) {
                        currentEntries.push(sub);
                    }
                });
            } else {
                subList.forEach((sub) => {
                    const existingIndex = currentEntries.findIndex(
                        (entry) => getSubLabel(entry).toLowerCase() === sub.toLowerCase()
                    );
                    if (existingIndex === -1) {
                        currentEntries.push({
                            label: sub,
                            subSubcategories: [...subSubList],
                        });
                    } else {
                        const existing = currentEntries[existingIndex];
                        if (typeof existing === "string") {
                            currentEntries[existingIndex] = {
                                label: existing,
                                subSubcategories: [...subSubList],
                            };
                        } else {
                            const existingSet = new Set(existing.subSubcategories.map((s) => s.toLowerCase()));
                            subSubList.forEach((ss) => {
                                if (!existingSet.has(ss.toLowerCase())) {
                                    existing.subSubcategories.push(ss);
                                    existingSet.add(ss.toLowerCase());
                                }
                            });
                        }
                    }
                });
            }
        }
    });

    return {
        business: sortCategoriesDict(activeBusiness),
        consulting: sortCategoriesDict(activeConsulting),
        events: sortCategoriesDict(activeEvents),
        jobs: sortCategoriesDict(activeJobs),
        allBusiness: sortCategoriesDict(allBusiness),
        allConsulting: sortCategoriesDict(allConsulting),
        allEvents: sortCategoriesDict(allEvents),
        allJobs: sortCategoriesDict(allJobs),
        categoryMetadataMap,
    };
}
