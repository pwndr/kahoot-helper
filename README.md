# kahoot-helper

Script console pour `kahoot.it`. Il lit les messages de la partie, retrouve le quiz via l'API publique de Kahoot et affiche la forme et la couleur de la bonne reponse a chaque question.

Projet non affilie a Kahoot.

## Utilisation

Ouvre `kahoot.it`, ouvre la console du navigateur (sur iPhone: Web Inspector depuis un Mac), puis colle:

```js
fetch('https://raw.githubusercontent.com/pwndr/kahoot-helper/main/kahoot-auto.js').then(r=>r.text()).then(t=>(0,eval)(t))
```

Colle-le avant d'entrer le PIN si possible.

## Fonctionnement

- La partie n'envoie jamais le titre du quiz au joueur. Le script ne sait donc pas quel quiz est joue au debut.
- Apres ta premiere reponse, la partie revele le texte de la bonne reponse. Le script cherche des quiz avec ce texte, les compare a la partie (nombre de blocs, types, nombre de choix, temps) et garde le bon.
- Pour avoir la reponse des la premiere question, donne le quiz au script avant le debut, dans la case du panneau puis OK:
  - le lien du quiz ou son identifiant (suite `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`): quiz exact, aucune ambiguite;
  - ou son titre, ou 5 mots de la question: quelques quiz peuvent rester candidats jusqu'a ta premiere reponse.

## Si tu fermes le panneau

- `x` masque le panneau, le bouton `KH` en haut a droite le rouvre. La collecte continue en arriere-plan.
- Recoller le script rouvre le panneau sans rien perdre.
- L'etat (quiz candidats, reponses revelees) est garde dans le navigateur pendant 3 heures, meme apres un rechargement de page. Une autre partie (autre PIN) remet tout a zero.
- Dans la console, `__kh.answers()` affiche toutes les reponses du quiz identifie.

## Limites

- Quiz prives introuvables. Recherche limitee aux premiers resultats de l'API.
- Si l'hote melange les reponses, la forme affichee peut etre fausse. Le texte reste fiable.
- Teste avec un faux navigateur (jsdom) et la vraie API Kahoot, pas en partie reelle sur iOS.
