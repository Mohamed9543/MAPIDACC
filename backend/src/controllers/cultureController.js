// controllers/cultureController.js
const Culture = require('../models/Culture');
const { getKcForCultureAndMonth } = require('./kcController');

// NOTE: Kc lookup is kept for getCultureById and createCulture only.
// getAllCultures no longer saves Kc back to DB — GET endpoints must be idempotent.

// ─── GET toutes les cultures ──────────────────────────────────────────────────
exports.getAllCultures = async (req, res) => {
  try {
    const isAdmin = req.userRole === 'admin';
    let filter = {};

    if (!isAdmin) {
      if (req.userId) {
        filter = { $or: [{ userId: req.userId }, { userId: null }] };
      } else {
        filter = { userId: null };
      }
    }

    const cultures = await Culture.find(filter).sort({ createdAt: -1 });
    const currentMonth = new Date().getMonth() + 1;

    const updated = cultures.map((culture) => {
      // Return a plain object with kc applied in memory — no DB write on a GET
      const obj = culture.toObject();
      return obj;
    });

    res.json({ success: true, data: updated });
  } catch (error) {
    console.error('❌ Erreur GET /cultures:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ─── GET culture par ID ───────────────────────────────────────────────────────
exports.getCultureById = async (req, res) => {
  try {
    const culture = await Culture.findById(req.params.id);
    if (!culture) {
      return res.status(404).json({ success: false, error: 'Culture non trouvée' });
    }
    const currentMonth = new Date().getMonth() + 1;
    const { kc, stade } = await getKcForCultureAndMonth(culture.nom, currentMonth);
    const data = culture.toObject();
    data.kcActuel    = kc;
    data.stadeActuel = stade;
    res.json({ success: true, data });
  } catch (error) {
    console.error('❌ Erreur GET /cultures/:id:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ─── POST nouvelle culture ────────────────────────────────────────────────────
exports.createCulture = async (req, res) => {
  try {
    console.log('📦 Données reçues:', req.body);

    const {
      parcelle, nom, variete, datePlantation,
      surface, nombreArbres,
      typeSol = 'limoneux',
      region,
      profondeurRacinaire,
      irrigation,
      debitGoutteur,
      nbGoutteursParArbre,
      densitePlantation,
      thetaCc,
      thetaPf,
      sableFraction,
      argileFraction,
      matOrganique,
      thetaSource,
      p,
      stockEauMm,
      stockEauUpdatedAt,
      kcManuel,
    } = req.body;

    const currentMonth = new Date().getMonth() + 1;
    const { kc, stade, source, found, type: cultureType } = await getKcForCultureAndMonth(nom, currentMonth);

    console.log(`🌿 Kc pour "${nom}" (mois ${currentMonth}): ${kc} — stade: ${stade}`);

    let densite;
    const parsedNombreArbres = nombreArbres ? parseInt(nombreArbres) : null;
    const parsedSurface = surface ? parseFloat(surface) : null;
    if (parsedNombreArbres && parsedSurface) {
      densite = Math.round((parsedNombreArbres / parsedSurface) * 10000);
    }

    const culture = new Culture({
      userId:             req.userRole === 'admin' ? null : (req.userId || null),
      parcelle:           parcelle || null,
      region:             region?.trim() || null,
      nom,
      variete,
      datePlantation:     datePlantation ? new Date(datePlantation) : null,
      surface:            parsedSurface,
      nombreArbres:       parsedNombreArbres,
      densite,
      kcActuel:           kc,
      stadeActuel:        stade,
      type:               cultureType || undefined,
      typeSol,
      profondeurRacinaire: profondeurRacinaire ? parseFloat(profondeurRacinaire) : null,
      // Système d'irrigation
      irrigation: irrigation ? {
        type:      irrigation.type      || 'goutte-a-goutte',
        debit:     irrigation.debit     ? parseFloat(irrigation.debit)     : null,
        efficacite:irrigation.efficacite? parseFloat(irrigation.efficacite): 0.9,
      } : undefined,
      debitGoutteur:       debitGoutteur       != null ? parseFloat(debitGoutteur)       : null,
      nbGoutteursParArbre: nbGoutteursParArbre != null ? parseInt(nbGoutteursParArbre)   : null,
      densitePlantation:   densitePlantation   != null ? parseFloat(densitePlantation)   : null,
      // Paramètres hydriques sol (FAO-56 §3.1)
      thetaCc: thetaCc != null ? parseFloat(thetaCc) : null,
      thetaPf: thetaPf != null ? parseFloat(thetaPf) : null,
      // Texture Saxton & Rawls
      sableFraction:  sableFraction  != null ? parseFloat(sableFraction)  : null,
      argileFraction: argileFraction != null ? parseFloat(argileFraction) : null,
      matOrganique:   matOrganique   != null ? parseFloat(matOrganique)   : null,
      thetaSource:    thetaSource    || null,
      p:                 p            != null ? parseFloat(p)            : null,
      stockEauMm:        stockEauMm   != null ? parseFloat(stockEauMm)   : null,
      stockEauUpdatedAt: stockEauUpdatedAt ? new Date(stockEauUpdatedAt) : null,
      kcManuel: kcManuel ? {
        ini: kcManuel.ini != null ? parseFloat(kcManuel.ini) : null,
        mid: kcManuel.mid != null ? parseFloat(kcManuel.mid) : null,
        end: kcManuel.end != null ? parseFloat(kcManuel.end) : null,
      } : undefined,
    });

    await culture.save();
    console.log('✅ Culture créée ID:', culture._id, '| Kc:', kc, '| Région:', region || 'non définie');

    res.status(201).json({
      success: true,
      data: culture,
      kcInfo: { kc, stade, source, found },
    });
  } catch (error) {
    console.error('❌ Erreur POST /cultures:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ─── PUT modifier une culture existante ───────────────────────────────────────
exports.updateCulture = async (req, res) => {
  try {
    if (!req.params.id || req.params.id.length < 10) {
      return res.status(400).json({ success: false, error: 'ID invalide' });
    }

    const isAdmin = req.userRole === 'admin';
    const culture = isAdmin
      ? await Culture.findById(req.params.id)
      : await Culture.findOne({
          _id: req.params.id,
          $or: [{ userId: req.userId || null }, { userId: null }],
        });

    if (!culture) {
      return res.status(404).json({ success: false, error: 'Culture non trouvée ou non autorisée' });
    }

    const {
      parcelle, region, nom, variete, datePlantation,
      surface, nombreArbres, typeSol, profondeurRacinaire, p,
      debitGoutteur, nbGoutteursParArbre, densitePlantation,
      thetaCc, thetaPf, sableFraction, argileFraction, matOrganique, thetaSource,
      irrigation, kcManuel, stockEauMm,
    } = req.body;

    // ─ Champs simples : appliqués seulement s'ils sont fournis ─────────────────
    if (parcelle !== undefined) culture.parcelle = parcelle || null;
    if (region !== undefined) culture.region = region?.trim() || null;
    if (variete !== undefined) culture.variete = variete;
    if (datePlantation !== undefined) culture.datePlantation = datePlantation ? new Date(datePlantation) : null;
    if (typeSol !== undefined) culture.typeSol = typeSol;
    if (profondeurRacinaire !== undefined) culture.profondeurRacinaire = profondeurRacinaire != null ? parseFloat(profondeurRacinaire) : null;
    if (p !== undefined) culture.p = p != null ? parseFloat(p) : null;
    if (debitGoutteur !== undefined) culture.debitGoutteur = debitGoutteur != null ? parseFloat(debitGoutteur) : null;
    if (nbGoutteursParArbre !== undefined) culture.nbGoutteursParArbre = nbGoutteursParArbre != null ? parseInt(nbGoutteursParArbre) : null;
    if (densitePlantation !== undefined) culture.densitePlantation = densitePlantation != null ? parseFloat(densitePlantation) : null;
    if (thetaCc !== undefined) culture.thetaCc = thetaCc != null ? parseFloat(thetaCc) : null;
    if (thetaPf !== undefined) culture.thetaPf = thetaPf != null ? parseFloat(thetaPf) : null;
    if (sableFraction !== undefined) culture.sableFraction = sableFraction != null ? parseFloat(sableFraction) : null;
    if (argileFraction !== undefined) culture.argileFraction = argileFraction != null ? parseFloat(argileFraction) : null;
    if (matOrganique !== undefined) culture.matOrganique = matOrganique != null ? parseFloat(matOrganique) : null;
    if (thetaSource !== undefined) culture.thetaSource = thetaSource || null;
    if (stockEauMm !== undefined) {
      culture.stockEauMm = stockEauMm != null ? parseFloat(stockEauMm) : null;
      culture.stockEauUpdatedAt = stockEauMm != null ? new Date() : null;
    }
    if (kcManuel !== undefined) {
      culture.kcManuel = {
        ini: kcManuel?.ini != null ? parseFloat(kcManuel.ini) : null,
        mid: kcManuel?.mid != null ? parseFloat(kcManuel.mid) : null,
        end: kcManuel?.end != null ? parseFloat(kcManuel.end) : null,
      };
    }
    if (irrigation !== undefined) {
      culture.irrigation = {
        type:       irrigation.type       || culture.irrigation?.type       || 'goutte-a-goutte',
        debit:      irrigation.debit      != null ? parseFloat(irrigation.debit)      : culture.irrigation?.debit,
        efficacite: irrigation.efficacite != null ? parseFloat(irrigation.efficacite) : culture.irrigation?.efficacite,
      };
    }

    // ─ Surface / nombre d'arbres : recalcule la densité si l'un des deux change ─
    if (surface !== undefined) culture.surface = surface != null ? parseFloat(surface) : null;
    if (nombreArbres !== undefined) culture.nombreArbres = nombreArbres != null ? parseInt(nombreArbres) : null;
    if (surface !== undefined || nombreArbres !== undefined) {
      if (culture.surface && culture.nombreArbres) {
        culture.densite = Math.round((culture.nombreArbres / culture.surface) * 10000);
      }
    }

    // ─ Débit total réévalué si un des paramètres du système d'irrigation change ─
    if (debitGoutteur !== undefined || nbGoutteursParArbre !== undefined || nombreArbres !== undefined) {
      if (culture.debitGoutteur && culture.nbGoutteursParArbre && culture.nombreArbres) {
        culture.irrigation = {
          ...(culture.irrigation?.toObject ? culture.irrigation.toObject() : culture.irrigation),
          debit: culture.debitGoutteur * culture.nbGoutteursParArbre * culture.nombreArbres,
        };
      }
    }

    // ─ Nom modifié : recalculer le Kc / type associés ──────────────────────────
    if (nom !== undefined && nom !== culture.nom) {
      culture.nom = nom;
      const currentMonth = new Date().getMonth() + 1;
      const { kc, stade, type: cultureType } = await getKcForCultureAndMonth(nom, currentMonth);
      culture.kcActuel = kc;
      culture.stadeActuel = stade;
      if (cultureType) culture.type = cultureType;
    }

    await culture.save();
    console.log('✅ Culture modifiée:', culture._id, culture.nom);

    res.json({ success: true, data: culture, message: 'Culture mise à jour' });
  } catch (error) {
    console.error('❌ Erreur PUT /cultures/:id:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ─── DELETE culture ───────────────────────────────────────────────────────────
exports.deleteCulture = async (req, res) => {
  try {
    console.log('🗑️ Suppression ID:', req.params.id);
    if (!req.params.id || req.params.id.length < 10) {
      return res.status(400).json({ success: false, error: 'ID invalide' });
    }
    const isAdmin = req.userRole === 'admin';
    let culture;
    if (isAdmin) {
      culture = await Culture.findByIdAndDelete(req.params.id);
    } else {
      culture = await Culture.findOneAndDelete({
        _id: req.params.id,
        $or: [{ userId: req.userId || null }, { userId: null }],
      });
    }
    if (!culture) {
      return res.status(404).json({ success: false, error: 'Culture non trouvée ou non autorisée' });
    }
    console.log('✅ Culture supprimée:', culture.nom);
    res.json({ success: true, message: 'Culture supprimée', data: culture });
  } catch (error) {
    console.error('❌ Erreur DELETE:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};