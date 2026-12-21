import ts from "typescript"
import { inData, entry } from "./data-paths.js"
import { ancestor } from "./ast.js"
import type { IContext } from "./core.js"

const dtoName = /(?:Dto|DTO)$/

/**
 * Находит ближайший член класса или интерфейса, через который тип может попасть в публичный контракт.
 */
const isContractMember = (child: ts.Node) => {
	const isMember =
		ts.isMethodDeclaration(child) ||
		ts.isGetAccessor(child) ||
		ts.isSetAccessor(child) ||
		ts.isConstructorDeclaration(child) ||
		ts.isPropertyDeclaration(child) ||
		ts.isPropertySignature(child) ||
		ts.isMethodSignature(child)

	return isMember
}

/**
 * Исключает из проверки публичного контракта члены с доступом private или protected.
 */
const restrictsAccess = (modifier: ts.ModifierLike) => {
	const restricted =
		modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword

	return restricted
}

/**
 * Извлекает имя типа из обычной ссылки или квалификатора встроенного импорта.
 */
const referencedType = (node: ts.Node) => {
	const inlineImport = ts.isImportTypeNode(node) && !node.isTypeOf
	const name = ts.isTypeReferenceNode(node) ? node.typeName : inlineImport ? node.qualifier : undefined

	if (!name) {
		return
	}

	return ts.isIdentifier(name) ? name : name.right
}

/**
 * Отличает транспортный тип от одноимённой функции, даже если имя функции заканчивается на Dto.
 */
const isValueFunction = (symbol: ts.Symbol, checker?: ts.TypeChecker) => {
	const declaration = symbol.valueDeclaration

	if (!declaration) {
		return false
	}

	if (ts.isFunctionDeclaration(declaration)) {
		return true
	}

	const value = ts.isVariableDeclaration(declaration) && declaration.initializer
	const callable = value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))

	if (callable) {
		return true
	}

	const signatures = checker?.getTypeOfSymbolAtLocation(symbol, declaration).getCallSignatures()

	return !!signatures?.length
}

/**
 * Проверяет, указывает ли имя на DTO напрямую, через импорт или
 * цепочку псевдонимов типов. Прерывает обход повторных ссылок.
 */
const isDto = (identifier: ts.Identifier, context: IContext, seen = new Set<ts.Symbol>()): boolean => {
	const binding = context.checker?.getSymbolAtLocation(identifier)
	const symbol =
		binding && binding.flags & ts.SymbolFlags.Alias ? context.checker?.getAliasedSymbol(binding) : binding
	const candidate = dtoName.test(identifier.text) || (symbol && dtoName.test(symbol.name))
	const valueOnly =
		candidate && symbol && !(symbol.flags & ts.SymbolFlags.Type) && isValueFunction(symbol, context.checker)

	if (valueOnly) {
		return false
	}

	if (dtoName.test(identifier.text)) {
		return true
	}

	const unresolved = !symbol || seen.has(symbol)

	if (unresolved) {
		return false
	}

	if (dtoName.test(symbol.name)) {
		return true
	}

	seen.add(symbol)

	/**
	 * Ищет вложенные ссылки на DTO в псевдонимах и полях
	 * интерфейсов проекта. Декларации внешних библиотек пропускает.
	 */
	const referencesDto = (definition: ts.Declaration) => {
		const source = definition.getSourceFile()
		const external =
			source.isDeclarationFile &&
			(context.isStandardLibrary?.(source) ||
				source.fileName.replaceAll("\\", "/").includes("/node_modules/"))
		const supported =
			!external && (ts.isTypeAliasDeclaration(definition) || ts.isInterfaceDeclaration(definition))

		if (!supported) {
			return false
		}

		/**
		 * Ищет ссылки на DTO внутри составного типа, пропуская запросы типа значения через typeof.
		 */
		const containsDto = (target: ts.Node): boolean => {
			if (ts.isTypeQueryNode(target)) {
				return false
			}

			const name = referencedType(target)
			const found = name && isDto(name, context, seen)

			if (found) {
				return true
			}

			return !!ts.forEachChild(target, containsDto)
		}

		if (ts.isInterfaceDeclaration(definition)) {
			return definition.members.some(containsDto)
		}

		return containsDto(definition.type)
	}

	const aliasesDto = !!symbol.declarations?.some(referencesDto)

	return aliasesDto
}

/**
 * Связывает повторные ссылки на DTO в одном экспортируемом псевдониме с первой диагностикой этого контракта.
 */
const reportAlias = (alias: ts.TypeAliasDeclaration, context: IContext) => {
	const exposed =
		entry(context.file) &&
		alias.modifiers?.some((modifier) => {
			return modifier.kind === ts.SyntaxKind.ExportKeyword
		})

	if (!exposed) {
		return
	}

	const positions: ts.Identifier[] = dtoName.test(alias.name.text) ? [alias.name] : []

	/**
	 * Собирает имена DTO в правой части объявления, включая квалифицированные ссылки.
	 */
	const collect = (node: ts.Node): void => {
		const identifier = referencedType(node)

		if (identifier) {
			if (isDto(identifier, context)) {
				positions.push(identifier)
			}
		}

		ts.forEachChild(node, collect)
	}

	for (const parameter of alias.typeParameters ?? []) {
		collect(parameter)
	}
	collect(alias.type)
	const [primary, ...other] = positions

	if (!primary) {
		return
	}

	/**
	 * Указывает в отчёте позицию дополнительного упоминания того же публичного контракта.
	 */
	const referenceLocation = (identifier: ts.Identifier) => {
		const position = context.source.getLineAndCharacterOfPosition(identifier.getStart())

		return { file: context.file, line: position.line + 1, column: position.character + 1 }
	}

	const related = other.map(referenceLocation)
	context.report(
		"DSA-DATA-003",
		primary,
		"DTO " + primary.text + " доступен за границей data. Передайте потребителю модель приложения.",
		undefined,
		{ related: related.length ? related : undefined },
	)
}

/**
 * Проверяет доступность типа в сигнатуре хранилища. Тела методов и
 * стрелочных полей могут свободно использовать внутренние DTO.
 */
const inPublicSignature = (node: ts.Identifier) => {
	const member = ancestor(node, isContractMember)
	const restricted = !member || !isContractMember(member) || member.modifiers?.some(restrictsAccess)

	if (restricted) {
		return false
	}

	const privateName = member.name && ts.isPrivateIdentifier(member.name)

	if (privateName) {
		return false
	}

	for (let current: ts.Node = node; current !== member; current = current.parent) {
		const parent = current.parent
		const implementation = ts.isFunctionLike(parent) && "body" in parent && parent.body === current

		if (implementation) {
			return false
		}

		const privateParameter = ts.isParameter(current) && current.modifiers?.some(restrictsAccess)

		if (privateParameter) {
			return false
		}
	}

	return true
}

/**
 * Проверяет передачу DTO через границу слоя и объединяет места одного публичного псевдонима.
 */
const inspectDto = (node: ts.Identifier, context: IContext) => {
	const parent = node.parent
	const exportedAlias =
		inData(context.file) && entry(context.file) && ts.findAncestor(node, ts.isTypeAliasDeclaration)

	if (exportedAlias) {
		if (node === exportedAlias.name) {
			reportAlias(exportedAlias, context)
		}

		return
	}

	const imported = ts.isImportSpecifier(parent) && node === (parent.propertyName ?? parent.name)
	const exported = ts.isExportSpecifier(parent) && node === (parent.propertyName ?? parent.name)
	const reference =
		ts.isTypeReferenceNode(parent) ||
		(ts.isImportTypeNode(parent) && parent.qualifier === node && !parent.isTypeOf) ||
		(ts.isQualifiedName(parent) && node === parent.right)
	const own = ts.isTypeAliasDeclaration(parent) || ts.isInterfaceDeclaration(parent)
	const unrelated = !(imported || exported || reference || own)

	if (unrelated) {
		return
	}

	if (!isDto(node, context)) {
		const publicSymbol = exported && inData(context.file) && entry(context.file)

		if (publicSymbol) {
			const declaration = ancestor(node, ts.isExportDeclaration)
			const reexportsContract =
				declaration &&
				ts.isExportDeclaration(declaration) &&
				declaration.moduleSpecifier &&
				/\.dto(?:\.|["'])/.test(declaration.moduleSpecifier.getText())

			if (reexportsContract) {
				context.report(
					"DSA-DATA-003",
					node,
					"Тип " +
						node.text +
						" открыт из файла DTO. Уточните, является ли он моделью приложения. Для модели используйте *.types.ts.",
					undefined,
					{ severity: "warning", confidence: "medium", reason: "possible-dto" },
				)
			}
		}

		return
	}

	const importedReference =
		reference && context.checker?.getSymbolAtLocation(node)?.declarations?.some(ts.isImportSpecifier)

	if (inData(context.file)) {
		const publicExport =
			entry(context.file) &&
			(exported ||
				(own &&
					ts.isInterfaceDeclaration(parent) &&
					parent.modifiers?.some((modifier) => {
						return modifier.kind === ts.SyntaxKind.ExportKeyword
					})))
		const hidden = !publicExport && !(inPublicSignature(node) && /\.store\./.test(context.file))

		if (hidden) {
			return
		}
	} else if (importedReference) {
		return
	}

	context.report(
		"DSA-DATA-003",
		node,
		"DTO " + node.text + " доступен за границей data. Передайте потребителю модель приложения.",
	)
}

/**
 * Проверяет, не выдаёт ли публичное поле, метод или геттер хранилища DTO через тип, выведенный компилятором.
 */
const inferredDto = (node: ts.Node, context: IContext) => {
	const checker = context.checker
	const hiddenMember =
		!checker ||
		!(ts.isGetAccessorDeclaration(node) || ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) ||
		node.type ||
		ts.isPrivateIdentifier(node.name) ||
		node.modifiers?.some(restrictsAccess)

	if (hiddenMember) {
		return
	}

	const signature = ts.isPropertyDeclaration(node) ? undefined : checker.getSignatureFromDeclaration(node)
	const type = signature ? checker.getReturnTypeOfSignature(signature) : checker.getTypeAtLocation(node.name)
	const label = checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation)

	if (/\b\w+(?:Dto|DTO)\b/.test(label)) {
		context.report(
			"DSA-DATA-003",
			node.name,
			"Публичный член store возвращает " + label + ". Откройте модель приложения.",
			undefined,
			{ reason: "inferred-dto" },
		)
	}
}

/**
 * Проверяет, выходит ли DTO за границу data через явное имя
 * типа или выведенный тип публичного члена хранилища.
 */
export const inspectDtoUsage = (node: ts.Node, context: IContext) => {
	const storeFile = inData(context.file) && /\.store\./.test(context.file)

	if (storeFile) {
		inferredDto(node, context)
	}

	if (ts.isIdentifier(node)) {
		inspectDto(node, context)
	}
}
